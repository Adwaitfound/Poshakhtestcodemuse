import { selectDates,type DateParams } from "./dates";
export const reportContextKey = "poshakh-report-context-v1";
export const reportContextEvent = "poshakh-report-context-changed";
export const reportAccounts = ["3802939053359868", "1556543769812764", "325761860503286"];
export const reportRoutes = ["/ads", "/ads/campaign-review", "/ads/explorer", "/ads/audience", "/ads/order-matches", "/ads/scenarios"];
export type ReportContext = DateParams & {
    account?: string;
};
export function readReportContext(value: unknown, now = new Date()): ReportContext {
    if (!value || typeof value !== "object" || Array.isArray(value))
        throw new Error("Saved report filters are invalid. Apply reporting dates again to replace them.");
    const item = value as Record<string, unknown>;
    if (item.account !== undefined && (typeof item.account !== "string" || !reportAccounts.includes(item.account)))
        throw new Error("Saved report account is invalid. Choose an account again.");
    if (typeof item.range !== "string")
        throw new Error("Saved reporting dates are invalid. Apply dates again.");
    const selection = selectDates({ range: item.range, since: typeof item.since === "string" ? item.since : undefined,
        until: typeof item.until === "string" ? item.until : undefined }, now);
    return { range: selection.range, ...(selection.range === "custom" && selection.period ? selection.period : {}),
        ...(typeof item.account === "string" ? { account: item.account } : {}) };
}
export function reportNavigationHref(href: string, context: ReportContext | null): string {
    const [path] = href.split(/[?#]/);
    if (!context || !path || !reportRoutes.includes(path) || href.includes("?") || href.includes("#"))
        return href;
    const query = new URLSearchParams();
    if (context.range)
        query.set("range", context.range);
    if (context.range === "custom" && context.since && context.until) {
        query.set("since", context.since);
        query.set("until", context.until);
    }
    if (path !== "/ads" && context.account)
        query.set("account", context.account);
    return query.size ? `${path}?${query}` : href;
}
