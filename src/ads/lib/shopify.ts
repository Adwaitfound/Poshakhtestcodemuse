import { amount,list,providerJson,record,text,type Period,type ShopifyReport } from "./reporting";
export type ShopifyConfig = {
    domain: string;
    version: string;
} & ({
    token: string;
    clientId?: never;
    clientSecret?: never;
} | {
    token?: never;
    clientId: string;
    clientSecret: string;
});
export function shopifyConfig(env: Record<string, string | undefined>): ShopifyConfig | null {
    const domain = env.SHOPIFY_STORE_DOMAIN?.trim().toLowerCase();
    const token = env.SHOPIFY_ADMIN_ACCESS_TOKEN?.trim();
    const clientId = env.SHOPIFY_CLIENT_ID?.trim();
    const clientSecret = env.SHOPIFY_CLIENT_SECRET?.trim();
    const version = env.SHOPIFY_API_VERSION?.trim();
    if (!domain && !token && !clientId && !clientSecret)
        return null;
    if (!domain || !version || (!token && (!clientId || !clientSecret)) || (token && (clientId || clientSecret))) {
        throw new Error("Shopify setup is incomplete or conflicting. Set the store, API version and either a client ID and secret or an Admin token.");
    }
    if (!/^[a-z0-9][a-z0-9-]*\.myshopify\.com$/.test(domain) || !/^\d{4}-(01|04|07|10)$/.test(version)) {
        throw new Error("Use the store's exact myshopify.com domain and a supported quarterly API version.");
    }
    if (token)
        return { domain, token, version };
    if (!clientId || !clientSecret)
        throw new Error("Shopify app credentials are incomplete.");
    return { domain, clientId, clientSecret, version };
}
let cached: {
    domain: string;
    clientId: string;
    secret: string;
    token: string;
    expiresAt: number;
} | undefined;
export async function getShopifyToken(config: ShopifyConfig, fetcher = fetch): Promise<string> {
    if (config.token !== undefined)
        return config.token;
    const app = config;
    if (cached && cached.domain === app.domain && cached.clientId === app.clientId &&
        cached.secret === app.clientSecret && cached.expiresAt > Date.now() + 60000)
        return cached.token;
    const response = await fetcher(`https://${app.domain}/admin/oauth/access_token`, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
            grant_type: "client_credentials",
            client_id: app.clientId,
            client_secret: app.clientSecret
        }),
        cache: "no-store",
        redirect: "error",
        signal: AbortSignal.timeout(20000)
    });
    if (!response.ok)
        throw new Error(`Shopify app authentication failed (HTTP ${response.status}). Verify installation, credentials and organisation access.`);
    const payload = record(await response.json());
    const token = text(payload.access_token);
    const scope = text(payload.scope).split(",").map(value => value.trim()).filter(Boolean);
    if (scope.length !== 1 || scope[0] !== "read_orders") {
        throw new Error("Shopify app permissions do not match the required read_orders-only access.");
    }
    const lifetime = amount(payload.expires_in);
    if (lifetime <= 60 || lifetime > 86400)
        throw new Error("Shopify returned an invalid token expiry.");
    cached = { domain: app.domain, clientId: app.clientId, secret: app.clientSecret, token, expiresAt: Date.now() + lifetime * 1000 };
    return token;
}
function ordersQuery(regional: boolean) {
    return `query AdsOrders($after: String, $filter: String!) {
  shop { myshopifyDomain currencyCode ianaTimezone }
  orders(first: 100, after: $after, sortKey: CREATED_AT, query: $filter) {
    nodes {
      cancelledAt
      displayFinancialStatus
      totalPriceSet { shopMoney { amount currencyCode } }
      ${regional ? "shippingAddress { countryCodeV2 province }" : ""}
    }
    pageInfo { hasNextPage endCursor }
  }
}`;
}
export type ShopifyRegion = {
    country: string;
    region: string;
    orders: number;
    grossOrderValue: number;
};
export type ShopifyRegionalReport = {
    store: ShopifyReport;
    regions: ShopifyRegion[];
    missingLocationOrders: number;
    missingLocationValue: number;
};
export async function fetchShopifyOrderPages(config: ShopifyConfig, period: Period, query: string, processPage: (data: Record<string, unknown>) => void, fetcher: typeof fetch = fetch): Promise<void> {
    const token = await getShopifyToken(config, fetcher);
    let after: string | null = null;
    const seen = new Set<string>();
    const end = new Date(`${period.until}T00:00:00Z`);
    end.setUTCDate(end.getUTCDate() + 1);
    const filter = `created_at:>='${period.since}T00:00:00Z' created_at:<'${end.toISOString()}'`;
    const deadline = Date.now() + 45000;
    for (let page = 0; page < 20; page++) {
        const remaining = deadline - Date.now();
        if (remaining <= 0)
            throw new Error("Shopify reporting time limit reached. Background import is required.");
        const response = await fetcher(`https://${config.domain}/admin/api/${config.version}/graphql.json`, {
            method: "POST",
            headers: { "Content-Type": "application/json", "X-Shopify-Access-Token": token },
            body: JSON.stringify({ query, variables: { after, filter } }),
            cache: "no-store", signal: AbortSignal.timeout(Math.min(20000, remaining)), redirect: "error"
        });
        const returnedVersion = response.headers.get("X-Shopify-API-Version");
        if (returnedVersion && returnedVersion !== config.version)
            throw new Error("Shopify API version fell forward. Update configuration before trusting this report.");
        const payload = record(await providerJson(response, "Shopify"));
        if (payload.errors !== undefined && list(payload.errors).length) {
            throw new Error("Shopify rejected the order query. Check read_orders access, API version and query limits.");
        }
        const data = record(payload.data);
        processPage(data);
        const orders = record(data.orders);
        const pageInfo = record(orders.pageInfo);
        if (typeof pageInfo.hasNextPage !== "boolean")
            throw new Error("Shopify pagination status is invalid.");
        if (!pageInfo.hasNextPage)
            return;
        after = text(pageInfo.endCursor);
        if (seen.has(after))
            throw new Error("Shopify repeated a pagination cursor. Report is incomplete.");
        seen.add(after);
    }
    throw new Error("Shopify reporting exceeded 2,000 orders. Background import is required; incomplete totals are not displayed.");
}
async function fetchOrders(config: ShopifyConfig, period: Period, regional: boolean, fetcher: typeof fetch): Promise<ShopifyRegionalReport> {
    let report: ShopifyReport | undefined;
    const regions = new Map<string, ShopifyRegion>();
    let missingLocationOrders = 0;
    let missingLocationValue = 0;
    await fetchShopifyOrderPages(config, period, ordersQuery(regional), data => {
        const shop = record(data.shop);
        const domain = text(shop.myshopifyDomain);
        const currency = text(shop.currencyCode);
        if (domain.toLowerCase() !== config.domain)
            throw new Error("Shopify returned a different store than requested.");
        report ??= { domain, currency, timezone: text(shop.ianaTimezone), orders: 0, grossOrderValue: 0 };
        const orders = record(data.orders);
        for (const raw of list(orders.nodes)) {
            const order = record(raw);
            if (order.cancelledAt !== null) {
                text(order.cancelledAt);
                continue;
            }
            if (!["PAID", "PARTIALLY_REFUNDED", "REFUNDED"].includes(text(order.displayFinancialStatus)))
                continue;
            const money = record(record(order.totalPriceSet).shopMoney);
            if (text(money.currencyCode) !== currency)
                throw new Error("Shopify order currency does not match the store currency.");
            const value = amount(money.amount);
            report.orders++;
            report.grossOrderValue += value;
            if (regional) {
                if (order.shippingAddress === undefined)
                    throw new Error("Shopify did not return the requested shipping region.");
                const address = order.shippingAddress === null ? null : record(order.shippingAddress);
                if (address && (address.countryCodeV2 === undefined || address.province === undefined)) {
                    throw new Error("Shopify did not return the requested shipping country and region.");
                }
                const country = address?.countryCodeV2;
                const region = address?.province;
                if (country !== null && country !== undefined && typeof country !== "string")
                    throw new Error("Shopify returned an invalid country.");
                if (region !== null && region !== undefined && typeof region !== "string")
                    throw new Error("Shopify returned an invalid region.");
                if (typeof country !== "string" || !country.trim() || typeof region !== "string" || !region.trim()) {
                    missingLocationOrders++;
                    missingLocationValue += value;
                }
                else {
                    const countryName = country.trim().toUpperCase();
                    const regionName = region.trim();
                    const key = JSON.stringify([countryName, regionName.toLowerCase()]);
                    const group = regions.get(key) ?? { country: countryName, region: regionName, orders: 0, grossOrderValue: 0 };
                    group.orders++;
                    group.grossOrderValue += value;
                    regions.set(key, group);
                }
            }
        }
    }, fetcher);
    if (!report)
        throw new Error("Shopify returned no store data.");
    return { store: report, regions: [...regions.values()], missingLocationOrders, missingLocationValue };
}
export async function fetchShopify(config: ShopifyConfig, period: Period, fetcher: typeof fetch = fetch): Promise<ShopifyReport> {
    return (await fetchOrders(config, period, false, fetcher)).store;
}
export async function fetchShopifyRegions(config: ShopifyConfig, period: Period, fetcher: typeof fetch = fetch): Promise<ShopifyRegionalReport> {
    return fetchOrders(config, period, true, fetcher);
}
