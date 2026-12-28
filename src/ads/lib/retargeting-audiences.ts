import { creationAccounts } from "./campaign-create";
import { fetchMetaRows } from "./meta";
import { record,text } from "./reporting";
export type RetargetingAudience = {
    id: string;
    name: string;
    subtype: string;
    pixelId: string | null;
    deliveryCode: number | null;
    operationCode: number | null;
    lower: number | null;
    upper: number | null;
    simpleRule: {
        event: string;
        pixelId: string;
        days: number;
    } | null;
};
function object(value: unknown): Record<string, unknown> | null {
    return value !== null && typeof value === "object" && !Array.isArray(value) ? record(value) : null;
}
function keysOnly(value: Record<string, unknown>, keys: string[]) {
    return Object.keys(value).every(key => keys.includes(key));
}
export function simpleWebsiteRule(raw: unknown): RetargetingAudience["simpleRule"] {
    if (typeof raw !== "string" || raw.length > 50000)
        return null;
    let value: unknown;
    try {
        value = JSON.parse(raw);
    }
    catch {
        return null;
    }
    const root = object(value), inclusion = object(root?.inclusions);
    if (!root || !keysOnly(root, ["inclusions"]) || !inclusion || !keysOnly(inclusion, ["operator", "rules"]) ||
        inclusion.operator !== "or" || !Array.isArray(inclusion.rules) || inclusion.rules.length !== 1)
        return null;
    const rule = object(inclusion.rules[0]);
    if (!rule || !keysOnly(rule, ["event_sources", "retention_seconds", "filter"]) ||
        !Array.isArray(rule.event_sources) || rule.event_sources.length !== 1 ||
        typeof rule.retention_seconds !== "number" || !Number.isSafeInteger(rule.retention_seconds) ||
        rule.retention_seconds <= 0 || rule.retention_seconds > 180 * 86400 || rule.retention_seconds % 86400 !== 0)
        return null;
    const source = object(rule.event_sources[0]), filter = object(rule.filter);
    if (!source || !keysOnly(source, ["type", "id"]) || source.type !== "pixel")
        return null;
    const pixelId = typeof source.id === "string" ? source.id :
        typeof source.id === "number" && Number.isSafeInteger(source.id) && source.id > 0 ? String(source.id) : "";
    if (!/^\d{1,30}$/.test(pixelId) || !filter || !keysOnly(filter, ["operator", "filters"]) ||
        filter.operator !== "and" || !Array.isArray(filter.filters) || filter.filters.length !== 1)
        return null;
    const event = object(filter.filters[0]);
    if (!event || !keysOnly(event, ["field", "operator", "value"]) || event.field !== "event" || event.operator !== "eq" ||
        typeof event.value !== "string" || !["AddToCart", "Purchase", "InitiateCheckout", "AddPaymentInfo"].includes(event.value))
        return null;
    return { event: event.value, pixelId, days: rule.retention_seconds / 86400 };
}
function optionalCode(value: unknown): number | null {
    if (value === undefined || value === null)
        return null;
    const code = record(value).code;
    if (code === undefined || code === null)
        return null;
    if (typeof code !== "number" || !Number.isSafeInteger(code) || code < 0)
        throw new Error("Meta returned an invalid audience status code.");
    return code;
}
function optionalCount(value: unknown): number | null {
    if (value === undefined || value === null || value === -1)
        return null;
    if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0)
        throw new Error("Meta returned an invalid audience size.");
    return value;
}
export function parseRetargetingAudiences(rows: unknown[]): RetargetingAudience[] {
    const seen = new Set<string>();
    return rows.map(raw => {
        const row = record(raw), id = text(row.id), name = text(row.name);
        if (!/^\d{1,30}$/.test(id) || seen.has(id))
            throw new Error("Meta returned an invalid or duplicate audience ID.");
        seen.add(id);
        const subtype = row.subtype == null ? "Unavailable" : text(row.subtype);
        const pixelId = row.pixel_id == null || row.pixel_id === "" ? null : text(row.pixel_id);
        if (pixelId !== null && !/^\d{1,30}$/.test(pixelId))
            throw new Error("Meta returned an invalid audience pixel ID.");
        const lower = optionalCount(row.approximate_count_lower_bound), upper = optionalCount(row.approximate_count_upper_bound);
        if (lower !== null && upper !== null && lower > upper)
            throw new Error("Meta returned inconsistent audience size bounds.");
        return { id, name, subtype, pixelId, deliveryCode: optionalCode(row.delivery_status),
            operationCode: optionalCode(row.operation_status), lower, upper,
            simpleRule: subtype === "WEBSITE" ? simpleWebsiteRule(row.rule) : null };
    });
}
export async function fetchRetargetingAudiences(config: {
    token: string;
    version: string;
}, account: string, fetcher: typeof fetch = fetch) {
    if (!creationAccounts.some(id => id === account))
        throw new Error("Audience inspection is restricted to approved creation accounts.");
    const rows = await fetchMetaRows({ ...config, ids: [account] }, account, "customaudiences", {
        fields: "id,name,subtype,pixel_id,delivery_status,operation_status,approximate_count_lower_bound,approximate_count_upper_bound,rule"
    }, fetcher);
    return parseRetargetingAudiences(rows);
}
