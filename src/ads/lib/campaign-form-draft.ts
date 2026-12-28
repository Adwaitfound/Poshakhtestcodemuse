import type { CompleteCampaign } from "./complete-campaign";
import { record } from "./reporting";
export function readCampaignFormDraft(value: unknown): CompleteCampaign {
    const row = record(value);
    const stringKeys = ["account", "campaign", "adset", "ad", "budget", "start", "end", "pixelId", "creativeId", "conversionDomain"] as const;
    for (const key of stringKeys) {
        if (typeof row[key] !== "string" || row[key].length > 300)
            throw new Error("Campaign recovery draft has invalid fields.");
    }
    if (!["3802939053359868", "1556543769812764"].includes(String(row.account)) ||
        !["manual", "advantage"].includes(String(row.audience)) || row.country !== "IN" ||
        !["all", "women", "men"].includes(String(row.gender)) ||
        typeof row.minAge !== "number" || !Number.isInteger(row.minAge) || row.minAge < 18 || row.minAge > 65 ||
        typeof row.maxAge !== "number" || !Number.isInteger(row.maxAge) || row.maxAge < 18 || row.maxAge > 65) {
        throw new Error("Campaign recovery draft has invalid account or audience settings.");
    }
    // Recover incomplete input, never request IDs, approvals or submission outcomes.
    return { requestId: "", account: String(row.account), campaign: String(row.campaign), adset: String(row.adset),
        ad: String(row.ad), budget: String(row.budget), start: String(row.start), end: String(row.end),
        pixelId: String(row.pixelId), creativeId: String(row.creativeId), conversionDomain: String(row.conversionDomain),
        audience: row.audience === "advantage" ? "advantage" : "manual", country: "IN",
        minAge: row.minAge, maxAge: row.maxAge, gender: row.gender === "women" ? "women" : row.gender === "men" ? "men" : "all" };
}
