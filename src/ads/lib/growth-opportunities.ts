import { fetchExplorer,type ExplorerReport } from "./explorer";
import { fetchMetaRows,metaAttribution,type MetaConfig } from "./meta";
import { amount,list,record,text,type Period } from "./reporting";
type Funnel = {
    carts: number | null;
    purchases: number | null;
};
export type GrowthOpportunity = {
    kind: "cart-review" | "scale-review";
    campaignId: string;
    campaignName: string;
    adId: string;
    adName: string;
    creativeId: string | null;
    spend: number;
    purchases: number;
    purchaseValue: number;
    carts: number | null;
    roas: number;
};
function eventValue(actions: unknown, type: string): number | null {
    if (actions === undefined || actions === null)
        return null;
    const entries = list(actions).map(record).filter(item => item.action_type === type);
    if (entries.length > 1)
        throw new Error("Meta returned duplicate funnel metrics.");
    return entries.length ? amount(entries[0]!.value) : null;
}
export function findGrowthOpportunities(report: ExplorerReport, rows: unknown[]): GrowthOpportunity[] {
    if (report.unmatchedAds || report.unmatchedAdInsights || report.unmatchedCampaignInsights) {
        throw new Error("Meta returned unmatched data; growth screening is unavailable until the report is complete.");
    }
    const metrics = new Map<string, Funnel>();
    for (const raw of rows) {
        const row = record(raw), id = text(row.ad_id);
        if (!/^\d+$/.test(id) || metrics.has(id))
            throw new Error("Meta returned an invalid or duplicate funnel ad ID.");
        metrics.set(id, {
            carts: eventValue(row.actions, "offsite_conversion.fb_pixel_add_to_cart"),
            purchases: eventValue(row.actions, "offsite_conversion.fb_pixel_purchase")
        });
    }
    const seen = new Set<string>(), results: GrowthOpportunity[] = [];
    for (const campaign of report.campaigns) {
        for (const ad of campaign.ads) {
            seen.add(ad.id);
            const funnel = metrics.get(ad.id), perf = ad.performance;
            if (!funnel || !perf || perf.spend <= 0 ||
                !["OUTCOME_SALES", "SALES", "CONVERSIONS"].includes(campaign.objective) ||
                !["ACTIVE", "PAUSED", "CAMPAIGN_PAUSED", "ADSET_PAUSED"].includes(ad.status))
                continue;
            if (funnel.purchases !== null && funnel.purchases !== perf.purchases) {
                throw new Error("Meta purchase metrics changed during screening. Retry with a consistent report.");
            }
            const common = { campaignId: campaign.id, campaignName: campaign.name, adId: ad.id, adName: ad.name,
                creativeId: ad.creative?.id ?? null,
                spend: perf.spend, purchases: perf.purchases, purchaseValue: perf.value, carts: funnel.carts,
                roas: perf.value / perf.spend };
            if (funnel.carts !== null && funnel.purchases !== null && funnel.carts >= 20 && funnel.carts >= 5 * Math.max(funnel.purchases, 1)) {
                results.push({ ...common, kind: "cart-review" });
            }
            if (campaign.status === "ACTIVE" && ad.status === "ACTIVE" && funnel.purchases !== null &&
                funnel.purchases >= 20 && perf.value > 0 && common.roas >= 3) {
                results.push({ ...common, kind: "scale-review" });
            }
        }
    }
    if ([...metrics.keys()].some(id => !seen.has(id)))
        throw new Error("Meta returned funnel rows without matching ads; no partial screening is shown.");
    return results.sort((a, b) => b.spend - a.spend || a.adId.localeCompare(b.adId) || a.kind.localeCompare(b.kind));
}
export async function fetchGrowthOpportunities(config: MetaConfig, account: string, period: Period, fetcher: typeof fetch = fetch) {
    const report = await fetchExplorer(config, account, period, fetcher);
    const rows = await fetchMetaRows(config, account, "insights", {
        ...metaAttribution(period), level: "ad", fields: "ad_id,actions"
    }, fetcher);
    return { opportunities: findGrowthOpportunities(report, rows), currency: report.currency, timezone: report.timezone, period };
}
