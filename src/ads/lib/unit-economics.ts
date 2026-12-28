export type EconomicsInput = {
    revenue: string;
    items: string;
    itemCost: string;
    deductions: string;
    acquisition: string;
};
export const economicsKey = "poshakh-ads-unit-economics-v1";
export const initialEconomics: EconomicsInput = { revenue: "", items: "", itemCost: "600", deductions: "", acquisition: "" };
export function readEconomics(value: unknown): EconomicsInput {
    if (!value || typeof value !== "object" || Array.isArray(value))
        throw new Error("Saved economics assumptions are invalid.");
    const raw = value as Record<string, unknown>;
    for (const key of Object.keys(initialEconomics))
        if (typeof raw[key] !== "string")
            throw new Error("Saved economics assumptions are incomplete.");
    return { revenue: String(raw.revenue), items: String(raw.items), itemCost: String(raw.itemCost),
        deductions: String(raw.deductions), acquisition: String(raw.acquisition) };
}
export function calculateEconomics(input: EconomicsInput) {
    function number(value: string, label: string, positive: boolean) {
        if (!/^\d{1,9}(?:\.\d{1,2})?$/.test(value))
            throw new Error(`Enter ${label} as a number with up to two decimals.`);
        const result = Number(value);
        if (positive && result <= 0)
            throw new Error(`${label} must be greater than zero.`);
        return result;
    }
    const revenue = number(input.revenue, "order value", true);
    const items = number(input.items, "items per order", true);
    const itemCost = number(input.itemCost, "cost per item", false);
    const deductions = number(input.deductions, "other deductions per order", false);
    const acquisition = input.acquisition === "" ? null : number(input.acquisition, "acquisition cost", false);
    const contribution = revenue - items * itemCost - deductions;
    return {
        contribution, breakEvenRoas: contribution > 0 ? revenue / contribution : null,
        resultAfterAds: acquisition === null ? null : contribution - acquisition
    };
}
