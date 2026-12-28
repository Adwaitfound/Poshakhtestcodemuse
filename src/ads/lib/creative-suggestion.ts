import type { ExplorerReport } from "./explorer";
import type { Period } from "./reporting";
export type CreativeSuggestion = {
    period: Period;
    account: string;
    candidate: {
        creativeId: string;
        creativeName: string | null;
        adId: string;
        adName: string;
        campaignName: string;
        spend: number;
        purchases: number;
        value: number;
        roas: number;
    } | null;
};
export function suggestCreative(report: ExplorerReport, period: Period): CreativeSuggestion {
    return { period, account: report.accountId, candidate: rankCreativeAds(report)[0] ?? null };
}
export function rankCreativeAds(report: ExplorerReport) {
    if (report.currency !== "INR" || report.timezone !== "Asia/Kolkata")
        throw new Error("Creative screening requires an INR account in India time.");
    if (report.unmatchedAds || report.unmatchedCampaignInsights || report.unmatchedAdInsights) {
        throw new Error("Meta returned incomplete or unmatched ad data. Creative screening is unavailable.");
    }
    const candidates = report.campaigns.flatMap(campaign => {
        if (!["OUTCOME_SALES", "CONVERSIONS"].includes(campaign.objective))
            return [];
        return campaign.ads.flatMap(ad => {
            if (!["ACTIVE", "PAUSED", "CAMPAIGN_PAUSED", "ADSET_PAUSED"].includes(ad.status) ||
                !ad.creative || !ad.performance || ad.performance.spend <= 0 ||
                ad.performance.purchases < 5 || ad.performance.value <= 0)
                return [];
            return [{ creativeId: ad.creative.id, creativeName: ad.creative.name, adId: ad.id, adName: ad.name,
                    videoId: ad.creative.videoId,
                    campaignName: campaign.name, spend: ad.performance.spend, purchases: ad.performance.purchases,
                    value: ad.performance.value, roas: ad.performance.value / ad.performance.spend }];
        });
    }).sort((a, b) => b.roas - a.roas || b.purchases - a.purchases || b.spend - a.spend || a.adId.localeCompare(b.adId));
    return candidates;
}
