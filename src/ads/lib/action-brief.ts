import type { ReviewCampaign } from "./campaign-review";
export type BriefItem = {
    kind: "active-sales" | "traffic" | "paused-example";
    item: ReviewCampaign;
};
export function buildActionBrief(campaigns: ReviewCampaign[], goal: number): BriefItem[] {
    if (!Number.isFinite(goal) || goal <= 0)
        throw new Error("The ROAS goal must be positive.");
    const withSpend = campaigns.filter(item => item.campaign.performance && item.campaign.performance.spend > 0)
        .sort((a, b) => (b.campaign.performance?.spend ?? 0) - (a.campaign.performance?.spend ?? 0));
    const sales = (item: ReviewCampaign) => ["OUTCOME_SALES", "SALES", "CONVERSIONS"].includes(item.campaign.objective);
    const underGoal = (item: ReviewCampaign) => {
        const performance = item.campaign.performance;
        return performance !== null && performance.value / performance.spend < goal;
    };
    const activeSales = withSpend.find(item => item.campaign.status === "ACTIVE" && sales(item) && underGoal(item));
    const traffic = withSpend.find(item => item.campaign.status === "ACTIVE" &&
        ["OUTCOME_TRAFFIC", "LINK_CLICKS"].includes(item.campaign.objective));
    const paused = withSpend.find(item => item.campaign.status === "PAUSED" && sales(item) && item.flag === "investigate");
    return [
        ...(activeSales ? [{ kind: "active-sales" as const, item: activeSales }] : []),
        ...(traffic ? [{ kind: "traffic" as const, item: traffic }] : []),
        ...(paused ? [{ kind: "paused-example" as const, item: paused }] : [])
    ];
}
