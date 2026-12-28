export type CampaignPlan = {
    budget9868: string;
    budget2764: string;
    days: string;
    orders: string;
    roas: string;
    productLinks: string;
    creativeNotes: string;
};
export const campaignPlanStorageKey = "poshakh-ads-campaign-plan-v1";
export const initialPlan: CampaignPlan = {
    budget9868: "3000",
    budget2764: "5000",
    days: "7",
    orders: "10",
    roas: "3",
    productLinks: "",
    creativeNotes: ""
};
export function readCampaignPlan(value: unknown): CampaignPlan {
    if (!value || typeof value !== "object" || Array.isArray(value))
        throw new Error("Saved plan is invalid.");
    const source = value as Record<string, unknown>;
    function field(key: keyof CampaignPlan): string {
        const result = source[key];
        const limit = key === "productLinks" ? 102450 : key === "creativeNotes" ? 5000 : 32;
        if (typeof result !== "string" || result.length > limit)
            throw new Error("Saved plan is incomplete, invalid or too large.");
        return result;
    }
    return {
        budget9868: field("budget9868"),
        budget2764: field("budget2764"),
        days: field("days"),
        orders: field("orders"),
        roas: field("roas"),
        productLinks: field("productLinks"),
        creativeNotes: field("creativeNotes")
    };
}
export const plannerAccounts = "3802939053359868/1556543769812764";
export function readCampaignPlanRecovery(value: unknown): {
    account: string;
    plan: CampaignPlan;
} {
    if (!value || typeof value !== "object" || Array.isArray(value) || !("account" in value) || !("plan" in value) ||
        value.account !== plannerAccounts)
        throw new Error("Two-account recovery scope is invalid.");
    return { account: plannerAccounts, plan: readCampaignPlan(value.plan) };
}
function numberField(value: string, label: string, max: number, pattern: RegExp): number {
    if (!pattern.test(value) || Number(value) <= 0 || Number(value) > max) {
        throw new Error(`${label} must be a positive number no greater than ${max}.`);
    }
    return Number(value);
}
export function calculatePlan(plan: CampaignPlan) {
    const currency = /^\d{1,8}(?:\.\d{1,2})?$/;
    const integer = /^\d+$/;
    const budget9868 = numberField(plan.budget9868, "Account 9868 daily budget", 10000000, currency);
    const budget2764 = numberField(plan.budget2764, "Account 2764 daily budget", 10000000, currency);
    const days = numberField(plan.days, "Test duration", 365, integer);
    const orders = numberField(plan.orders, "Daily order goal", 100000, integer);
    const roas = numberField(plan.roas, "ROAS target", 100, /^\d{1,3}(?:\.\d{1,2})?$/);
    const links = plan.productLinks.split(/\r?\n/).map(link => link.trim()).filter(Boolean);
    if (links.length > 50 || links.some(link => {
        if (link.length > 2048)
            return true;
        try {
            return new URL(link).protocol !== "https:";
        }
        catch {
            return true;
        }
    }))
        throw new Error("Product links must be valid HTTPS URLs, one per line (maximum 50).");
    if (plan.creativeNotes.length > 5000)
        throw new Error("Creative notes must be 5,000 characters or fewer.");
    const daily = budget9868 + budget2764;
    return {
        daily,
        total9868: budget9868 * days,
        total2764: budget2764 * days,
        total: daily * days,
        costPerOrder: daily / orders,
        revenueTarget: daily * roas,
        revenuePerOrder: daily * roas / orders
    };
}
export function addCreativeReference(plan: CampaignPlan, accountId: string, campaignId: string, adId: string): CampaignPlan {
    if (![accountId, campaignId, adId].every(id => /^\d+$/.test(id)))
        throw new Error("Invalid Meta reference.");
    calculatePlan(plan);
    const reference = `Meta account ${accountId}, campaign ${campaignId}, ad ${adId}`;
    if (plan.creativeNotes.split("\n").includes(reference))
        return plan;
    const updated = { ...plan, creativeNotes: [plan.creativeNotes, reference].filter(Boolean).join("\n") };
    calculatePlan(updated);
    return updated;
}
