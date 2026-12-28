import { adsEnvironment } from "@/ads/environment";
import "server-only";
import { shopifyDateLimit,shopifyPeriodAvailable } from "./dates";
import { fetchMetaAccount,metaConfig,resolveMetaPeriod } from "./meta";
import { reportingPeriod,type AccountReport,type Connection,type Period,type ShopifyReport } from "./reporting";
import { fetchShopify,shopifyConfig } from "./shopify";
function failure(provider: string, error: unknown): Connection<never> {
    // Do not log provider bodies or request objects: these can contain credentials or customer data.
    console.error("Ads reporting failed", { provider, type: error instanceof Error ? error.name : "Unknown" });
    const message = error instanceof Error && !["TypeError", "SyntaxError", "TimeoutError", "AbortError"].includes(error.name)
        ? error.message
        : `${provider} could not be reached or returned invalid data. Retry and check the connection.`;
    return { status: "error", message };
}
export async function loadDashboard(period: ReturnType<typeof reportingPeriod> | null = reportingPeriod()) {
    const [meta, shopify] = await Promise.all([
        (async (): Promise<Connection<AccountReport & {
            period: Period;
        }>[]> => {
            try {
                const config = metaConfig(adsEnvironment());
                if (!config)
                    return [{ status: "unconfigured", message: "Connect read-only access to all three Meta accounts." }];
                return Promise.all(config.ids.map(async (id) => {
                    try {
                        const resolved = await resolveMetaPeriod(config, id, period);
                        return { status: "connected", data: { ...await fetchMetaAccount(config, id, resolved), period: resolved }, fetchedAt: new Date().toISOString() };
                    }
                    catch (error) {
                        const result = failure(`Meta account ${id}`, error);
                        return result.status === "error" ? { ...result, message: `Account ${id}: ${result.message}` } : result;
                    }
                }));
            }
            catch (error) {
                return [failure("Meta", error)];
            }
        })(),
        (async (): Promise<Connection<ShopifyReport>> => {
            try {
                if (!period || !shopifyPeriodAvailable(period))
                    return { status: "unconfigured", message: shopifyDateLimit };
                const config = shopifyConfig(adsEnvironment());
                if (!config)
                    return { status: "unconfigured", message: "Connect authorised Shopify read_orders access." };
                return { status: "connected", data: await fetchShopify(config, period), fetchedAt: new Date().toISOString() };
            }
            catch (error) {
                return failure("Shopify", error);
            }
        })()
    ]);
    return { meta, shopify };
}
