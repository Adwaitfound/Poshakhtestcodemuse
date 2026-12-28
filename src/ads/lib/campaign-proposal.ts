import { suggestAccount } from "./account-suggestion";
import { fetchAudience } from "./audience";
import { creationAccounts } from "./campaign-create";
import { rankCreativeAds } from "./creative-suggestion";
import { fetchExplorer } from "./explorer";
import { fetchMetaAccount,type MetaConfig } from "./meta";
import { fetchProductDemand } from "./product-demand";
import { reportingPeriod } from "./reporting";
import { fetchShopifyRegions,type ShopifyConfig } from "./shopify";
type Evidence<T> = {
    status: "ready";
    data: T;
} | {
    status: "error";
    message: string;
};
async function evidence<T>(label: string, load: () => Promise<T>): Promise<Evidence<T>> {
    try {
        return { status: "ready", data: await load() };
    }
    catch (issue) {
        console.error("Campaign proposal evidence unavailable", { label, type: issue instanceof Error ? issue.name : "Unknown" });
        return { status: "error", message: issue instanceof Error && !["TypeError", "SyntaxError", "TimeoutError", "AbortError"].includes(issue.name)
                ? issue.message : `${label} could not be retrieved. Check the connection and retry later.` };
    }
}
export async function collectCampaignProposal(meta: MetaConfig, shop: ShopifyConfig | null, fetcher: typeof fetch = fetch) {
    if (creationAccounts.some(id => !meta.ids.includes(id)))
        throw new Error("Both approved accounts must be configured for reporting.");
    const period = reportingPeriod();
    const accounts: {
        id: string;
        report: Evidence<Awaited<ReturnType<typeof fetchMetaAccount>>>;
        audience: Evidence<Awaited<ReturnType<typeof fetchAudience>>>;
        creatives: Evidence<ReturnType<typeof rankCreativeAds>>;
    }[] = [];
    // Sequential account reads avoid a burst of metadata and library requests.
    for (const id of creationAccounts) {
        const report = await evidence(`Account ${id.slice(-4)}`, () => fetchMetaAccount(meta, id, period, fetcher));
        if (report.status === "error") {
            accounts.push({ id, report,
                audience: { status: "error", message: "Not requested because this account's report failed; no further calls were made to this account." },
                creatives: { status: "error", message: "Not requested because this account's report failed; no further calls were made to this account." } });
            continue;
        }
        const audience = await evidence(`Audience ${id.slice(-4)}`, () => fetchAudience(meta, id, null, period, fetcher));
        const creatives = await evidence(`Creatives ${id.slice(-4)}`, async () => rankCreativeAds(await fetchExplorer(meta, id, period, fetcher)));
        accounts.push({ id, report, audience, creatives });
    }
    const reports = accounts.flatMap(account => account.report.status === "ready" ? [account.report.data] : []);
    const accountChoice = reports.length === creationAccounts.length
        ? suggestAccount(reports, period, creationAccounts)
        : null;
    const products = await evidence("Shopify product demand", async () => {
        if (!shop)
            throw new Error("Shopify is not configured.");
        return fetchProductDemand(shop, period, fetcher);
    });
    const regions = await evidence("Shopify regional demand", async () => {
        if (!shop)
            throw new Error("Shopify is not configured.");
        return fetchShopifyRegions(shop, period, fetcher);
    });
    return { checkedAt: new Date().toISOString(), period, accounts, accountChoice, products, regions };
}
