import type { CellResult,LabPlan,TestVariable } from "./audience-lab";
import { independentLabPlan,rankAudienceResults } from "./audience-lab";
import { validCalendarDate } from "./dates";
import type { Period } from "./reporting";
export const audienceTestHistoryKey = "poshakh-audience-test-history-v1";
const maxRuns = 30;
type SavedCell = {
    key: string;
    name: string;
    themeId: string;
    age: {
        min: number;
        max: number;
    };
    gender: "all" | "women" | "men";
    creative: string;
    interests: {
        id: string;
        name: string;
        type?: string;
    }[];
};
type SavedResult = CellResult & {
    roas: number | null;
    cpa: number | null;
    evidence: string;
};
export type AudienceTestHistoryEntry = {
    id: string;
    savedAt: string;
    checkedAt: string;
    account: string;
    period: Period;
    variable: TestVariable;
    decision: string;
    plan: {
        daily: number;
        days: number;
        targetPurchases: number;
        breakEvenRoas: number | null;
        products: string[];
        creatives: string[];
        activeBatchKeys: string[];
        cells: SavedCell[];
    };
    results: SavedResult[];
};
function isObject(value: unknown): value is Record<string, unknown> {
    return !!value && typeof value === "object" && !Array.isArray(value);
}
function validTimestamp(value: unknown): value is string {
    return typeof value === "string" && Number.isFinite(Date.parse(value)) &&
        new Date(value).toISOString() === value;
}
function validText(value: unknown, max: number, nonempty = false): value is string {
    return typeof value === "string" && value.length <= max && (!nonempty || !!value.trim());
}
function validMetric(value: unknown): value is number | null {
    return value === null || typeof value === "number" && Number.isFinite(value) && value >= 0;
}
function validEntry(value: unknown): value is AudienceTestHistoryEntry {
    if (!isObject(value) || typeof value.id !== "string" ||
        !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value.id) ||
        !validTimestamp(value.savedAt) || !validTimestamp(value.checkedAt) ||
        !["1556543769812764", "3802939053359868"].includes(String(value.account)) ||
        !isObject(value.period) || !validText(value.period.since, 10, true) ||
        !validText(value.period.until, 10, true) || !validCalendarDate(value.period.since) ||
        !validCalendarDate(value.period.until) ||
        value.period.since > value.period.until ||
        !["audience", "age", "creative", "value-rule"].includes(String(value.variable)) ||
        !validText(value.decision, 1000, true) || !isObject(value.plan) ||
        typeof value.plan.daily !== "number" || !Number.isFinite(value.plan.daily) || value.plan.daily <= 0 ||
        typeof value.plan.days !== "number" || !Number.isInteger(value.plan.days) || value.plan.days < 1 ||
        value.plan.days > 90 || typeof value.plan.targetPurchases !== "number" ||
        !Number.isInteger(value.plan.targetPurchases) || value.plan.targetPurchases < 1 ||
        !(value.plan.breakEvenRoas === null || typeof value.plan.breakEvenRoas === "number" &&
            Number.isFinite(value.plan.breakEvenRoas) && value.plan.breakEvenRoas > 0) ||
        !Array.isArray(value.plan.products) || value.plan.products.length !== 3 ||
        value.plan.products.some(item => !validText(item, 300, true)) ||
        !Array.isArray(value.plan.creatives) || value.plan.creatives.length !== 3 ||
        value.plan.creatives.some(item => !validText(item, 300, true)) ||
        !Array.isArray(value.plan.cells) || value.plan.cells.length < 2 || value.plan.cells.length > 10 ||
        !Array.isArray(value.plan.activeBatchKeys) || !value.plan.activeBatchKeys.length ||
        value.plan.activeBatchKeys.length > value.plan.cells.length ||
        new Set(value.plan.activeBatchKeys).size !== value.plan.activeBatchKeys.length ||
        !Array.isArray(value.results) || value.results.length < 1 ||
        value.results.length > value.plan.cells.length)
        return false;
    const savedPlan = value.plan;
    if (!isObject(savedPlan) || !Array.isArray(savedPlan.cells) ||
        !Array.isArray(savedPlan.activeBatchKeys) || !Array.isArray(value.results))
        return false;
    const savedCells = savedPlan.cells;
    const activeBatchKeys = savedPlan.activeBatchKeys;
    const savedResults = value.results;
    const cellKeys = savedCells.map(cell => isObject(cell) ? cell.key : null);
    const cellsValid = savedCells.every(cell => isObject(cell) && validText(cell.key, 80, true) &&
        validText(cell.name, 150, true) && validText(cell.themeId, 80, true) && isObject(cell.age) &&
        typeof cell.age.min === "number" && Number.isInteger(cell.age.min) && typeof cell.age.max === "number" &&
        Number.isInteger(cell.age.max) && cell.age.min >= 18 &&
        cell.age.max <= 65 && cell.age.min <= cell.age.max &&
        ["all", "women", "men"].includes(String(cell.gender)) && validText(cell.creative, 300, true) &&
        Array.isArray(cell.interests) && cell.interests.length <= 5 && cell.interests.every(item => isObject(item) &&
        typeof item.id === "string" && /^\d{1,30}$/.test(item.id) && validText(item.name, 300, true) &&
        (item.type === undefined || validText(item.type, 40, true))));
    const activeKeysValid = new Set(cellKeys).size === cellKeys.length && activeBatchKeys.every(key => typeof key === "string" &&
        savedCells.some(cell => isObject(cell) && cell.key === key));
    const resultKeys = savedResults.map(row => isObject(row) ? row.key : null);
    const resultsValid = new Set(resultKeys).size === resultKeys.length &&
        savedResults.every(row => isObject(row) && activeBatchKeys.includes(row.key) && validText(row.key, 80, true) &&
            typeof row.id === "string" && /^\d{1,30}$/.test(row.id) && validText(row.name, 300) &&
            validMetric(row.spend) && validMetric(row.purchases) && validMetric(row.value) &&
            validMetric(row.dailyBudget) && validMetric(row.roas) && validMetric(row.cpa) &&
            validText(row.targeting, 5000) && validText(row.attribution, 1000) &&
            validText(row.optimization, 200) && typeof row.campaign === "string" && /^\d{1,30}$/.test(row.campaign) &&
            validText(row.evidence, 100));
    return cellsValid && activeKeysValid && resultsValid;
}
export function readAudienceTestHistory(value: unknown): AudienceTestHistoryEntry[] {
    const entries = Array.isArray(value) ? value.filter(validEntry) : [];
    if (!Array.isArray(value) || value.length > maxRuns || entries.length !== value.length ||
        new Set(entries.map(entry => entry.id)).size !== entries.length) {
        throw new Error("Saved test history is invalid or too large; it was not changed.");
    }
    return entries;
}
export function createAudienceTestHistoryEntry(input: {
    id: string;
    savedAt: string;
    checkedAt: string;
    period: Period;
    plan: LabPlan;
    results: CellResult[];
    decision: string;
}): AudienceTestHistoryEntry {
    const plan = independentLabPlan(input.plan), variable = plan.testVariable ?? "audience";
    const decision = input.decision.trim();
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(input.id) ||
        !validTimestamp(input.savedAt) || !validTimestamp(input.checkedAt) ||
        !validCalendarDate(input.period.since) || !validCalendarDate(input.period.until) ||
        input.period.since > input.period.until || decision.length < 1 || decision.length > 1000) {
        throw new Error("Add a decision note and use valid result dates before saving this run.");
    }
    const cells = plan.cells!.map(cell => ({
        key: cell.key, name: cell.name, themeId: cell.themeId, age: cell.age, gender: cell.gender,
        creative: cell.creative ?? plan.creatives[0]!,
        interests: cell.interests.map(({ id, name, type }) => ({ id, name, ...(type ? { type } : {}) }))
    }));
    const ranked = rankAudienceResults(input.results, Number(plan.targetPurchases), plan.breakEvenRoas.trim() ? Number(plan.breakEvenRoas) : null);
    const entry: AudienceTestHistoryEntry = {
        id: input.id, savedAt: input.savedAt, checkedAt: input.checkedAt, account: plan.account,
        period: input.period, variable, decision,
        plan: { daily: Number(plan.daily), days: Number(plan.days), targetPurchases: Number(plan.targetPurchases),
            breakEvenRoas: plan.breakEvenRoas.trim() ? Number(plan.breakEvenRoas) : null,
            products: [...plan.products], creatives: [...plan.creatives],
            activeBatchKeys: plan.activeBatchKeys ?? plan.cells!.map(cell => cell.key), cells },
        results: ranked
    };
    if (!cells.length || !entry.results.every(row => cells.some(cell => cell.key === row.key)) ||
        !validEntry(entry))
        throw new Error("This run contains incomplete or invalid settings and cannot be saved.");
    return entry;
}
export function appendAudienceTestHistory(history: unknown, entry: unknown) {
    const saved = readAudienceTestHistory(history);
    if (!validEntry(entry) || saved.some(item => item.id === entry.id))
        throw new Error("This test-history entry is invalid or already saved.");
    if (saved.length >= maxRuns)
        throw new Error("Test history is full. Export or remove an older run before saving another.");
    return [...saved, entry];
}
export function removeAudienceTestHistoryEntry(history: unknown, id: string) {
    const saved = readAudienceTestHistory(history);
    if (!saved.some(entry => entry.id === id))
        throw new Error("The selected history entry was not found.");
    return saved.filter(entry => entry.id !== id);
}
