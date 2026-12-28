import type { AudienceRow,AudienceSection } from "./audience";
export type AudienceAnalysis = {
    status: "unavailable";
    reason: "error" | "empty";
} | {
    status: "ready";
    spend: number;
    purchases: number | null;
    value: number | null;
    baselineRoas: number | null;
    purchaseLeader: AudienceRow | null;
    relativeLeader: AudienceRow | null;
    noPurchaseLeader: AudienceRow | null;
    spendLeader: AudienceRow | null;
};
export const comparisonMinimumPurchases = 5;
export function screenDemographics(section: AudienceSection) {
    if (section.status === "error")
        return { candidate: null, reason: section.message };
    const rows = section.rows;
    if (!rows.length || rows.some(row => row.purchases === null || row.value === null)) {
        return { candidate: null, reason: "Complete purchase count and value are not available for this breakdown." };
    }
    const spend = rows.reduce((sum, row) => sum + row.spend, 0);
    const value = rows.reduce((sum, row) => sum + (row.value ?? 0), 0);
    const baseline = spend > 0 ? value / spend : null;
    const eligible = rows.filter(row => row.spend > 0 && (row.purchases ?? 0) >= 20 &&
        row.dimensions.length === 2 && /^(18-24|25-34|35-44|45-54|55-64|65\+)$/.test(row.dimensions[0] ?? "") &&
        ["male", "female"].includes(row.dimensions[1] ?? "") && baseline !== null && (row.value ?? 0) / row.spend > baseline)
        .sort((a, b) => (b.value ?? 0) / b.spend - (a.value ?? 0) / a.spend ||
        (b.purchases ?? 0) - (a.purchases ?? 0) || a.dimensions.join().localeCompare(b.dimensions.join()));
    const first = eligible[0], second = eligible[1];
    if (!first)
        return { candidate: null, reason: "No recognized adult age/gender group has 20 reported purchases and ROAS above its breakdown baseline." };
    if (second && first.value! / first.spend === second.value! / second.spend) {
        return { candidate: null, reason: "The leading groups tie on reported ROAS; no unique demographic candidate was selected." };
    }
    return { candidate: first, reason: "Above-baseline reported ROAS with at least 20 purchases. This is a review heuristic, not evidence that restricting targeting will improve results." };
}
export function deliveryLocations(section: AudienceSection): AudienceRow[] {
    if (section.status === "error")
        return [];
    return section.rows.filter(row => row.dimensions[0] === "IN").sort((a, b) => b.spend - a.spend).slice(0, 5);
}
export function analyseAudience(section: AudienceSection, country?: string): AudienceAnalysis {
    if (section.status === "error")
        return { status: "unavailable", reason: "error" };
    const rows = country ? section.rows.filter(row => row.dimensions[0]?.toUpperCase() === country) : section.rows;
    if (rows.length === 0)
        return { status: "unavailable", reason: "empty" };
    const spend = rows.reduce((sum, row) => sum + row.spend, 0);
    const purchases = rows.every(row => row.purchases !== null) ? rows.reduce((sum, row) => sum + (row.purchases ?? 0), 0) : null;
    const value = rows.every(row => row.value !== null) ? rows.reduce((sum, row) => sum + (row.value ?? 0), 0) : null;
    const baselineRoas = spend > 0 && value !== null ? value / spend : null;
    const purchaseLeader = [...rows].filter(row => row.purchases !== null && row.purchases > 0)
        .sort((a, b) => (b.purchases ?? 0) - (a.purchases ?? 0) || b.spend - a.spend)[0] ?? null;
    const relativeLeader = baselineRoas === null ? null : [...rows]
        .filter(row => row.spend > 0 && row.purchases !== null && row.purchases >= comparisonMinimumPurchases && row.value !== null && row.value / row.spend > baselineRoas)
        .sort((a, b) => (b.value ?? 0) / b.spend - (a.value ?? 0) / a.spend || (b.purchases ?? 0) - (a.purchases ?? 0) || b.spend - a.spend)[0] ?? null;
    const noPurchaseLeader = [...rows].filter(row => row.spend > 0 && row.purchases === 0)
        .sort((a, b) => b.spend - a.spend)[0] ?? null;
    const spendLeader = [...rows].filter(row => row.spend > 0).sort((a, b) => b.spend - a.spend)[0] ?? null;
    return { status: "ready", spend, purchases, value, baselineRoas, purchaseLeader, relativeLeader, noPurchaseLeader, spendLeader };
}
