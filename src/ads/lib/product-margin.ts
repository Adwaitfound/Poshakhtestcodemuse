export type ProductMarginAssumption = {
    price: string;
    costs: string;
};
export type ProductMarginAssumptions = Record<string, ProductMarginAssumption>;
function amount(raw: string, label: string, allowZero = true) {
    if (!/^\d{1,8}(?:\.\d{1,2})?$/.test(raw))
        throw new Error(`${label} must be a non-negative amount with up to two decimals.`);
    const value = Number(raw);
    if (!Number.isFinite(value) || (!allowZero && value <= 0))
        throw new Error(`${label} must be ${allowZero ? "non-negative" : "greater than zero"}.`);
    return value;
}
export function readProductMarginAssumptions(value: unknown): ProductMarginAssumptions {
    if (!value || typeof value !== "object" || Array.isArray(value))
        throw new Error("Saved product assumptions are invalid.");
    const result: ProductMarginAssumptions = {};
    for (const [id, raw] of Object.entries(value)) {
        if (!/^\d{1,30}$/.test(id) || !raw || typeof raw !== "object" || Array.isArray(raw))
            throw new Error("Saved product assumptions are invalid.");
        const row = raw as Record<string, unknown>;
        if (typeof row.price !== "string" || row.price.length > 32 || typeof row.costs !== "string" || row.costs.length > 32)
            throw new Error("Saved product assumptions are invalid or too large.");
        result[id] = { price: row.price, costs: row.costs };
    }
    return result;
}
export function estimateProductMargin(input: ProductMarginAssumption) {
    if (!input.price && !input.costs)
        return null;
    const price = amount(input.price, "Price", false);
    const costs = amount(input.costs, "All variable costs", true);
    const contribution = price - costs;
    return { contribution, breakEvenRoas: contribution > 0 ? price / contribution : null };
}
