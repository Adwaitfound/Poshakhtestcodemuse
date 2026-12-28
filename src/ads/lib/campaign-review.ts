import type { ExplorerAd,ExplorerCampaign,ExplorerReport } from "./explorer";
import type { MatchGroup } from "./order-matching";
export type MatchTotal = {
    orders: number;
    value: number;
};
export type ReviewFlag = "investigate" | "limited" | "incomplete";
export type ReviewAd = {
    ad: ExplorerAd;
    match: MatchTotal | null;
    flag: ReviewFlag;
};
export type ReviewCampaign = {
    campaign: ExplorerCampaign;
    match: MatchTotal | null;
    campaignOnly: MatchTotal | null;
    ads: ReviewAd[];
    flag: ReviewFlag;
};
function screen(performance: ExplorerCampaign["performance"], match: MatchTotal | null): ReviewFlag {
    if (!performance || !match)
        return "incomplete";
    return performance.spend > 0 && performance.purchases >= 5 && match.orders > 0 ? "investigate" : "limited";
}
function sum(groups: MatchGroup[]): MatchTotal {
    return groups.reduce((total, group) => ({ orders: total.orders + group.orders, value: total.value + group.value }), { orders: 0, value: 0 });
}
export function buildCampaignReview(report: ExplorerReport, groups: MatchGroup[] | null): {
    campaigns: ReviewCampaign[];
    unmatchedGroups: number;
} {
    const accountGroups = groups?.filter(group => group.campaign.accountId === report.accountId) ?? null;
    const campaigns = report.campaigns.map(campaign => {
        const matches = accountGroups?.filter(group => group.campaign.id === campaign.id) ?? null;
        const match = matches === null ? null : sum(matches);
        const ads = campaign.ads.map(ad => {
            const adMatch = matches === null ? null : sum(matches.filter(group => group.ad?.id === ad.id));
            return { ad, match: adMatch, flag: screen(ad.performance, adMatch) };
        }).sort((a, b) => (b.ad.performance?.spend ?? 0) - (a.ad.performance?.spend ?? 0));
        return {
            campaign, match, ads, flag: screen(campaign.performance, match),
            campaignOnly: matches === null ? null : sum(matches.filter(group => group.ad === null))
        };
    });
    const ids = new Set(report.campaigns.map(campaign => campaign.id));
    const unmatchedGroups = accountGroups?.filter(group => !ids.has(group.campaign.id) ||
        (group.ad !== null && !report.campaigns.find(campaign => campaign.id === group.campaign.id)?.ads.some(ad => ad.id === group.ad?.id))).length ?? 0;
    return { campaigns, unmatchedGroups };
}
