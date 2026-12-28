import { adsEnvironment } from "@/ads/environment";
import { selectDates,shopifyDateLimit,shopifyPeriodAvailable,type DateParams,type DateSelection } from "./dates";
import { campaignStatusFilter,fetchExplorer,type ExplorerCampaign,type ExplorerReport } from "./explorer";
import { fetchMetaRows,resolveMetaPeriod,type MetaConfig } from "./meta";
import { fetchOrderAttribution } from "./order-attribution";
import type { MatchSummary } from "./order-matching";
import { record,text,type Period } from "./reporting";
import { shopifyConfig,type ShopifyConfig } from "./shopify";
export type ComparisonInput = DateParams & {
    account?: string;
    campaign?: string;
};
export type MatchResult = {
    status: "connected";
    orders: number;
    value: number;
    currency: string;
} | {
    status: "unavailable";
    message: string;
};
export type ComparisonSide = {
    selection: DateSelection;
    period: Period;
    report: ExplorerReport;
    campaign: ExplorerCampaign | null;
    campaignError: string | null;
    matches: MatchResult | null;
};
type Dependencies = {
    resolve: typeof resolveMetaPeriod;
    explorer: typeof fetchExplorer;
    campaigns: (config: MetaConfig, id: string) => Promise<CampaignOption[]>;
    attribution: (config: MetaConfig, shop: ShopifyConfig, period: Period) => Promise<{
        summary: MatchSummary;
        currency: string;
    }>;
    shopConfig: () => ShopifyConfig | null;
};
export type CampaignOption = {
    id: string;
    name: string;
    status: string;
};
export async function fetchCampaignOptions(config: MetaConfig, id: string, fetcher: typeof fetch = fetch): Promise<CampaignOption[]> {
    const rows = await fetchMetaRows(config, id, "campaigns", {
        filtering: campaignStatusFilter, fields: "id,name,effective_status,objective"
    }, fetcher);
    const seen = new Set<string>();
    return rows.map(item => {
        const row = record(item), campaignId = text(row.id);
        if (!/^\d+$/.test(campaignId) || seen.has(campaignId))
            throw new Error("Meta returned an invalid or duplicate campaign ID.");
        seen.add(campaignId);
        return { id: campaignId, name: text(row.name), status: text(row.effective_status) };
    });
}
export function comparisonDependencies(): Dependencies {
    const requests = new Map<string, Promise<Response>>();
    const matches = new Map<string, ReturnType<Dependencies["attribution"]>>();
    const fetcher: typeof fetch = async (input, init) => {
        const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
        const pathname = new URL(url).pathname;
        if (!/\/act_\d+\/(?:campaigns|ads)$/.test(pathname))
            return fetch(input, init);
        let response = requests.get(url);
        if (!response) {
            response = fetch(input, init);
            requests.set(url, response);
        }
        return (await response).clone();
    };
    return {
        resolve: (config, id, period, now) => resolveMetaPeriod(config, id, period, now, fetcher),
        explorer: (config, id, period) => fetchExplorer(config, id, period, fetcher),
        campaigns: (config, id) => fetchCampaignOptions(config, id, fetcher),
        attribution: (config, shop, period) => {
            const key = `${period.since}/${period.until}`;
            let result = matches.get(key);
            if (!result) {
                result = fetchOrderAttribution(config, shop, period, fetcher);
                matches.set(key, result);
            }
            return result;
        },
        shopConfig: () => shopifyConfig(adsEnvironment())
    };
}
function message(issue: unknown, fallback: string) {
    return issue instanceof Error && !["TypeError", "SyntaxError", "TimeoutError", "AbortError"].includes(issue.name)
        ? issue.message : fallback;
}
export async function loadComparisonSide(config: MetaConfig, input: ComparisonInput, defaultRange: string, defaultName: string, now = new Date(), dependencies: Dependencies = comparisonDependencies()): Promise<ComparisonSide> {
    const selection = selectDates({ ...input, range: input.range ?? defaultRange }, now);
    const account = input.account ?? config.ids[0];
    if (typeof account !== "string" || !config.ids.includes(account))
        throw new Error("Select a configured account.");
    if (input.campaign !== undefined && (typeof input.campaign !== "string" || (input.campaign !== "" && !/^\d+$/.test(input.campaign)))) {
        throw new Error("Select a valid campaign ID.");
    }
    const period = await dependencies.resolve(config, account, selection.period, now);
    const report = await dependencies.explorer(config, account, period);
    const named = report.campaigns.filter(item => item.name.toLowerCase() === defaultName.toLowerCase());
    const archived = named.filter(item => item.status === "ARCHIVED");
    const campaign = input.campaign === undefined
        ? named.length === 1 ? named[0] ?? null : archived.length === 1 ? archived[0] ?? null : null
        : report.campaigns.find(item => item.id === input.campaign) ?? null;
    const campaignError = input.campaign && !campaign ? "That campaign was not returned for this account. Select another campaign." : null;
    let matches: MatchResult | null = null;
    if (campaign) {
        if (!selection.period || !shopifyPeriodAvailable(period, now))
            matches = { status: "unavailable", message: shopifyDateLimit };
        else {
            try {
                const shop = dependencies.shopConfig();
                if (!shop)
                    throw new Error("Shopify is not configured.");
                const data = await dependencies.attribution(config, shop, period);
                const groups = data.summary.groups.filter(group => group.campaign.accountId === account && group.campaign.id === campaign.id);
                matches = { status: "connected", orders: groups.reduce((sum, group) => sum + group.orders, 0),
                    value: groups.reduce((sum, group) => sum + group.value, 0), currency: data.currency };
            }
            catch (issue) {
                console.error("Campaign comparison Shopify matching failed", { type: issue instanceof Error ? issue.name : "Unknown" });
                matches = { status: "unavailable", message: message(issue, "Shopify or Meta could not be reached or returned invalid data.") };
            }
        }
    }
    return { selection, period, report, campaign, campaignError, matches };
}
export function comparisonFailure(issue: unknown): string {
    console.error("Campaign comparison Meta reporting failed", { type: issue instanceof Error ? issue.name : "Unknown" });
    return message(issue, "Meta could not be reached or returned invalid data. Retry and check the connection.");
}
