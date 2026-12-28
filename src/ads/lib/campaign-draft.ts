export type CompleteDraft = {
    account: string;
    campaign: string;
    adset: string;
    budget: string;
    start: string;
    end: string;
    audience: "manual" | "advantage";
    country: string;
    minAge: string;
    maxAge: string;
    gender: "all" | "women" | "men";
    creative: "existing" | "new";
    creativeId: string;
    productUrl: string;
    copy: string;
    headline: string;
    mediaNotes: string;
};
export const completeDraftKey = "poshakh-ads-complete-draft-v1";
export const emptyCompleteDraft: CompleteDraft = {
    account: "3802939053359868", campaign: "", adset: "", budget: "", start: "", end: "",
    audience: "manual", country: "IN", minAge: "18", maxAge: "65", gender: "all",
    creative: "existing", creativeId: "", productUrl: "", copy: "", headline: "", mediaNotes: ""
};
export function readCompleteDraft(value: unknown): CompleteDraft {
    if (!value || typeof value !== "object" || Array.isArray(value))
        throw new Error("Saved draft is invalid.");
    const raw = value as Record<string, unknown>;
    for (const key of Object.keys(emptyCompleteDraft)) {
        if (typeof raw[key] !== "string" || raw[key].length > (["copy", "headline", "mediaNotes"].includes(key) ? 5000 : 300))
            throw new Error("Saved draft is incomplete, invalid or too large.");
    }
    if (!["3802939053359868", "1556543769812764"].includes(String(raw.account)))
        throw new Error("Saved draft account is not approved.");
    if (!["manual", "advantage"].includes(String(raw.audience)) || !["all", "women", "men"].includes(String(raw.gender)) ||
        !["existing", "new"].includes(String(raw.creative)))
        throw new Error("Saved draft has invalid choices.");
    return {
        account: String(raw.account), campaign: String(raw.campaign), adset: String(raw.adset),
        budget: String(raw.budget), start: String(raw.start), end: String(raw.end),
        audience: raw.audience === "advantage" ? "advantage" : "manual", country: String(raw.country),
        minAge: String(raw.minAge), maxAge: String(raw.maxAge),
        gender: raw.gender === "women" ? "women" : raw.gender === "men" ? "men" : "all",
        creative: raw.creative === "new" ? "new" : "existing", creativeId: String(raw.creativeId),
        productUrl: String(raw.productUrl), copy: String(raw.copy), headline: String(raw.headline), mediaNotes: String(raw.mediaNotes)
    };
}
export function draftIssues(draft: CompleteDraft): string[] {
    const issues: string[] = [];
    if (!["3802939053359868", "1556543769812764"].includes(draft.account))
        issues.push("Choose an approved account.");
    if (!draft.campaign.trim() || !draft.adset.trim() || draft.campaign.length > 200 || draft.adset.length > 200)
        issues.push("Enter campaign and ad-set names, each up to 200 characters.");
    if (!/^\d{1,8}(\.\d{1,2})?$/.test(draft.budget) || Number(draft.budget) <= 0)
        issues.push("Enter a positive daily budget in INR.");
    const start = Date.parse(draft.start), end = Date.parse(draft.end);
    if (!draft.start || !draft.end || !Number.isFinite(start) || !Number.isFinite(end) || end <= start)
        issues.push("Choose valid start and end times, with the end after the start.");
    if (!/^[A-Z]{2}$/.test(draft.country))
        issues.push("Enter a two-letter country code.");
    const min = Number(draft.minAge), max = Number(draft.maxAge);
    if (!/^\d+$/.test(draft.minAge) || !/^\d+$/.test(draft.maxAge) || min < 18 || max > 65 || min > max)
        issues.push("Choose valid ages between 18 and 65.");
    if (draft.creative === "existing" && !/^\d+$/.test(draft.creativeId))
        issues.push("Enter an existing numeric Meta creative ID.");
    if (draft.creative === "new") {
        try {
            if (new URL(draft.productUrl).protocol !== "https:")
                throw new Error();
        }
        catch {
            issues.push("Enter a valid HTTPS product URL.");
        }
        if (!draft.copy.trim())
            issues.push("Enter ad copy for the new creative.");
        if (!draft.mediaNotes.trim())
            issues.push("Describe the image or video to use.");
    }
    if ([draft.copy, draft.headline, draft.mediaNotes].some(value => value.length > 5000))
        issues.push("Creative fields must each be 5,000 characters or fewer.");
    return issues;
}
