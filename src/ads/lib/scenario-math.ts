import type { Period } from "./reporting";
export type History = {
    period: Period;
    spend: number;
    purchases: number | null;
    value: number | null;
};
export function historicalScenario(histories: History[], budget: number): {
    minValue: number;
    maxValue: number;
    minPurchases: number;
    maxPurchases: number;
} | null {
    if (histories.length !== 2 || !Number.isFinite(budget) || budget <= 0 ||
        histories.some(h => h.spend <= 0 || h.purchases === null || h.purchases < 20 || h.value === null))
        return null;
    const values = histories.map(h => budget * (h.value ?? 0) / h.spend);
    const purchases = histories.map(h => budget * (h.purchases ?? 0) / h.spend);
    return { minValue: Math.min(...values), maxValue: Math.max(...values), minPurchases: Math.min(...purchases), maxPurchases: Math.max(...purchases) };
}
