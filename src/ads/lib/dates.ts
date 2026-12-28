import type { Period } from "./reporting";
export type DateParams = {
    range?: string;
    since?: string;
    until?: string;
};
export type DateSelection = {
    range: "today" | "yesterday" | "7d" | "30d" | "90d" | "lifetime" | "custom";
    period: Period | null;
};
function day(value: string) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value))
        throw new Error("Dates must use YYYY-MM-DD.");
    const parsed = new Date(`${value}T00:00:00Z`);
    if (!Number.isFinite(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== value)
        throw new Error("Enter valid calendar dates.");
    return parsed;
}
export function validCalendarDate(value: string): boolean {
    try {
        day(value);
        return true;
    }
    catch {
        return false;
    }
}
function shift(value: Date, count: number) {
    const result = new Date(value);
    result.setUTCDate(result.getUTCDate() + count);
    return result.toISOString().slice(0, 10);
}
export function selectDates(params: DateParams, now = new Date()): DateSelection {
    const range = params.range ?? "30d";
    if (!["today", "yesterday", "7d", "30d", "90d", "lifetime", "custom"].includes(range))
        throw new Error("Select a valid date range.");
    const today = day(now.toISOString().slice(0, 10));
    if (range === "lifetime")
        return { range, period: null };
    if (range === "custom") {
        if (typeof params.since !== "string" || typeof params.until !== "string")
            throw new Error("Choose a start and end date.");
        const start = day(params.since), end = day(params.until);
        if (start > end || end > today)
            throw new Error("Start must precede end, and dates cannot be in the future (UTC).");
        return { range, period: { since: params.since, until: params.until } };
    }
    const end = range === "today" ? shift(today, 0) : shift(today, -1);
    const days = range === "7d" ? 7 : range === "30d" ? 30 : range === "90d" ? 90 : 1;
    return { range: range as DateSelection["range"], period: { since: shift(day(end), 1 - days), until: end } };
}
export function shopifyPeriodAvailable(period: Period, now = new Date()): boolean {
    const today = day(now.toISOString().slice(0, 10));
    return day(period.since) >= day(shift(today, -59));
}
export const shopifyDateLimit = "Shopify data unavailable for this range: the current read_orders access normally covers only the most recent 60 days. Choose a newer range; older access has not been verified.";
export function dateHref(path: string, selection: DateSelection, extras: Record<string, string> = {}) {
    const query = new URLSearchParams(extras);
    query.set("range", selection.range);
    if (selection.range === "custom" && selection.period) {
        query.set("since", selection.period.since);
        query.set("until", selection.period.until);
    }
    return `${path}?${query}`;
}
