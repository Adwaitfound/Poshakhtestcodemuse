export const competitorTestsStorageKey = "poshakh-competitor-tests-v1";
export const competitorTestsLimit = 30;
export const competitorTestAccounts = ["1556543769812764", "3802939053359868"] as const;
export const competitorTestVariables = ["hook", "offer", "format"] as const;
export const competitorBriefLimit = 300;
export type OwnTestEvidence = {
    result: string;
    decision: string;
    runReference: string;
};
export function canSaveCompetitorDraft(draftAccount: string, currentAccount: string): boolean {
    return draftAccount === currentAccount && competitorTestAccounts.some(account => account === currentAccount);
}
export type CompetitorTest = {
    id: string;
    savedAt: string;
    account: string;
    sourceUrl: string;
    brand: string;
    observedHook: string;
    observedOffer: string;
    observedFormat: string;
    observedCta: string;
    observationDate: string;
    hypothesis: string;
    originalBrief: string;
    variable: typeof competitorTestVariables[number];
    targetCpa: number;
    targetRoas: number;
    minPurchases: number;
    ownEvidence: OwnTestEvidence;
};
const keys = ["id", "savedAt", "account", "sourceUrl", "brand", "observedHook", "observedOffer",
    "observedFormat", "hypothesis", "originalBrief", "variable", "targetCpa", "targetRoas", "minPurchases"];
const optionalKeys = ["ownEvidence", "observedCta", "observationDate"];
export function localObservationToday(now = new Date()): string {
    return `${String(now.getFullYear()).padStart(4, "0")}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
}
function observationDate(value: unknown): string {
    if (value === "")
        return "";
    if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value) || value.startsWith("0000-")) {
        throw new Error("Observation date must be a valid calendar date, not in the future.");
    }
    const parsed = new Date(`${value}T00:00:00.000Z`);
    if (!Number.isFinite(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== value || value > localObservationToday()) {
        throw new Error("Observation date must be a valid calendar date, not in the future.");
    }
    return value;
}
function observedCta(value: unknown): string {
    if (typeof value !== "string" || value.length > 500)
        throw new Error("Observed CTA must be at most 500 characters.");
    return value.trim();
}
export function readOwnTestEvidence(value: unknown): OwnTestEvidence {
    if (!value || typeof value !== "object" || Array.isArray(value))
        throw new Error("Invalid own-test evidence.");
    const row = value as Record<string, unknown>;
    const fields = ["result", "decision", "runReference"];
    if (Object.keys(row).length !== fields.length || fields.some(key => !Object.hasOwn(row, key))) {
        throw new Error("Invalid own-test evidence fields.");
    }
    function optionalText(value: unknown, label: string, max: number) {
        if (typeof value !== "string" || value.length > max)
            throw new Error(`${label} must be at most ${max} characters.`);
        return value.trim();
    }
    return { result: optionalText(row.result, "Own result", 1000), decision: optionalText(row.decision, "Own decision", 1000),
        runReference: optionalText(row.runReference, "Run reference", 500) };
}
export function adLibraryUrl(value: unknown): string {
    if (typeof value !== "string" || value.length > 2048 || value !== value.trim() || /[\s\\]/.test(value)) {
        throw new Error("Enter a valid public Facebook Ad Library URL.");
    }
    const input = /^(?:www\.)?facebook\.com\//i.test(value) ? `https://${value}` : value;
    if (!/^https:\/\/(?:www\.)?facebook\.com\//i.test(input)) {
        throw new Error("Use an HTTPS Facebook Ad Library URL without credentials or a port.");
    }
    let url: URL;
    try {
        url = new URL(input);
    }
    catch {
        throw new Error("Enter a valid public Facebook Ad Library URL.");
    }
    if (url.protocol !== "https:" || !["www.facebook.com", "facebook.com"].includes(url.hostname) ||
        url.username || url.password || url.port || !/^\/ads\/library(?:\/|$)/.test(url.pathname)) {
        throw new Error("Use an HTTPS Facebook Ad Library URL without credentials or a port.");
    }
    return url.href;
}
function text(value: unknown, label: string, max: number): string {
    if (typeof value !== "string" || !value.trim() || value.length > max) {
        throw new Error(`${label} is required and must be at most ${max} characters.`);
    }
    return value.trim();
}
function number(value: unknown, label: string, integer = false): number {
    if (typeof value !== "number" || !Number.isFinite(value) || value <= 0 ||
        value > 1000000000 || (integer && !Number.isInteger(value))) {
        throw new Error(`${label} must be a positive ${integer ? "whole number" : "number"}.`);
    }
    return value;
}
export function readCompetitorTest(value: unknown): CompetitorTest {
    if (!value || typeof value !== "object" || Array.isArray(value))
        throw new Error("Invalid notebook entry.");
    const row = value as Record<string, unknown>;
    const hasEvidence = Object.hasOwn(row, "ownEvidence");
    if (Object.keys(row).some(key => !keys.includes(key) && !optionalKeys.includes(key)) ||
        keys.some(key => !Object.hasOwn(row, key))) {
        throw new Error("Invalid notebook entry fields.");
    }
    const id = text(row.id, "ID", 100);
    if (!/^[a-zA-Z0-9_-]+$/.test(id))
        throw new Error("Invalid entry ID.");
    const savedAt = text(row.savedAt, "Saved date", 24);
    if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(savedAt) ||
        !Number.isFinite(Date.parse(savedAt)) || new Date(savedAt).toISOString() !== savedAt) {
        throw new Error("Invalid saved date.");
    }
    if (typeof row.account !== "string" || !competitorTestAccounts.includes(row.account as typeof competitorTestAccounts[number])) {
        throw new Error("Choose an approved lab account.");
    }
    if (typeof row.variable !== "string" || !competitorTestVariables.includes(row.variable as typeof competitorTestVariables[number])) {
        throw new Error("Choose one test variable.");
    }
    return {
        id, savedAt, account: row.account, sourceUrl: adLibraryUrl(row.sourceUrl),
        brand: text(row.brand, "Brand", 120), observedHook: text(row.observedHook, "Observed hook", 500),
        observedOffer: text(row.observedOffer, "Observed offer", 500),
        observedFormat: text(row.observedFormat, "Observed format", 500),
        observedCta: Object.hasOwn(row, "observedCta") ? observedCta(row.observedCta) : "",
        observationDate: Object.hasOwn(row, "observationDate") ? observationDate(row.observationDate) : "",
        hypothesis: text(row.hypothesis, "Hypothesis", 1000), originalBrief: text(row.originalBrief, "Original brief", 2000),
        variable: row.variable as CompetitorTest["variable"], targetCpa: number(row.targetCpa, "Target CPA"),
        targetRoas: number(row.targetRoas, "Target ROAS"), minPurchases: number(row.minPurchases, "Minimum purchases", true),
        ownEvidence: hasEvidence ? readOwnTestEvidence(row.ownEvidence) : { result: "", decision: "", runReference: "" }
    };
}
export function readCompetitorTests(value: unknown): CompetitorTest[] {
    if (!Array.isArray(value) || value.length > competitorTestsLimit)
        throw new Error("Invalid or oversized notebook.");
    const entries = value.map(readCompetitorTest);
    if (new Set(entries.map(entry => entry.id)).size !== entries.length)
        throw new Error("Duplicate notebook IDs.");
    return entries;
}
export function parseCompetitorTests(raw: string | null): CompetitorTest[] {
    if (raw === null)
        return [];
    let parsed: unknown;
    try {
        parsed = JSON.parse(raw);
    }
    catch {
        throw new Error("Saved notebook is invalid; it was not overwritten.");
    }
    return readCompetitorTests(parsed);
}
export function appendCompetitorTest(entries: unknown, entry: unknown): CompetitorTest[] {
    const saved = readCompetitorTests(entries);
    const next = readCompetitorTest(entry);
    if (saved.length >= competitorTestsLimit)
        throw new Error("Notebook is full (30 entries). Remove an entry first.");
    if (saved.some(item => item.id === next.id))
        throw new Error("Duplicate notebook ID.");
    return [...saved, next];
}
export function removeCompetitorTest(entries: unknown, id: string): CompetitorTest[] {
    const saved = readCompetitorTests(entries);
    if (!saved.some(entry => entry.id === id))
        throw new Error("Notebook entry not found.");
    return saved.filter(entry => entry.id !== id);
}
export function updateOwnTestEvidence(entries: unknown, id: string, account: string, evidence: unknown): CompetitorTest[] {
    const saved = readCompetitorTests(entries);
    const validated = readOwnTestEvidence(evidence);
    const existing = saved.find(entry => entry.id === id);
    if (!existing || existing.account !== account)
        throw new Error("Entry not found for this account.");
    return saved.map(entry => entry.id === id ? { ...entry, ownEvidence: validated } : entry);
}
export type NotebookStorage = Pick<Storage, "getItem" | "setItem">;
export function loadCompetitorTests(storage: NotebookStorage): {
    raw: string | null;
    entries: CompetitorTest[];
} {
    const raw = storage.getItem(competitorTestsStorageKey);
    return { raw, entries: parseCompetitorTests(raw) };
}
// localStorage has no atomic compare-and-swap; this checks the copy immediately before writing.
export function saveCompetitorTests(storage: NotebookStorage, expectedRaw: string | null, entries: unknown): string {
    const validated = readCompetitorTests(entries);
    if (storage.getItem(competitorTestsStorageKey) !== expectedRaw) {
        throw new Error("Notebook changed in another tab. Reload saved entries before trying again.");
    }
    parseCompetitorTests(expectedRaw);
    const raw = JSON.stringify(validated);
    storage.setItem(competitorTestsStorageKey, raw);
    return raw;
}
export function competitorTestBrief(value: unknown): string {
    const entry = readCompetitorTest(value);
    const brief = `Test only: ${entry.variable}\nHypothesis: ${entry.hypothesis}\nCreative: ${entry.originalBrief}\nOur success: CPA ≤ ${entry.targetCpa}; ROAS ≥ ${entry.targetRoas}; purchases ≥ ${entry.minPurchases}.`;
    if (brief.length > competitorBriefLimit) {
        throw new Error(`Brief is ${brief.length} characters; shorten the hypothesis or original brief to fit the ${competitorBriefLimit}-character plan limit. Nothing was truncated.`);
    }
    return brief;
}
