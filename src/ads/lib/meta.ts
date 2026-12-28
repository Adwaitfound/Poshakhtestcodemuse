import { validCalendarDate } from "./dates";
import { amount,list,providerJson,record,text,type AccountReport,type Period } from "./reporting";
export type MetaConfig = {
    token: string;
    version: string;
    ids: string[];
};
export async function accountResponseJson(response: Response, account: string, label: string): Promise<unknown> {
    if (response.ok)
        return response.json();
    let code: number | undefined, subcode: number | undefined;
    try {
        const body: unknown = await response.json();
        if (body && typeof body === "object" && !Array.isArray(body) && "error" in body) {
            const error = body.error;
            if (error && typeof error === "object" && !Array.isArray(error)) {
                if ("code" in error && typeof error.code === "number" && Number.isSafeInteger(error.code) && error.code >= 0)
                    code = error.code;
                if ("error_subcode" in error && typeof error.error_subcode === "number" && Number.isSafeInteger(error.error_subcode) && error.error_subcode >= 0)
                    subcode = error.error_subcode;
            }
        }
    }
    catch (issue) {
        console.error("Could not parse Meta account error response", { type: issue instanceof Error ? issue.name : "Unknown" });
    }
    const detail = code === undefined ? "" : `, Meta code ${code}${subcode === undefined ? "" : ` / ${subcode}`}`;
    const guidance = code !== undefined && [4, 17, 32, 613, 80000, 80003, 80004].includes(code)
        ? "Meta is rate limiting this request. Wait before retrying; repeated checks can prolong the limit. Check the app's Marketing API usage or contact Meta support if it persists."
        : code === 190
            ? "Meta rejected the access token. Refresh the authorized connection privately and restart the local app; do not paste credentials into chat."
            : "Check the account's reporting access, API version and Meta connection.";
    throw new Error(`Account ending ${account.slice(-4)}: Meta ${label} failed (HTTP ${response.status}${detail}). ${guidance}`);
}
export function metaConfig(env: Record<string, string | undefined>): MetaConfig | null {
    const token = env.META_ACCESS_TOKEN?.trim();
    const version = env.META_API_VERSION?.trim();
    const rawIds = env.META_ACCOUNT_IDS?.trim();
    if (!token && !version && !rawIds)
        return null;
    if (!token || !version || !rawIds)
        throw new Error("Meta setup is incomplete. Set token, API version and three account IDs.");
    const ids = rawIds.split(",").map(id => id.trim());
    if (!/^v\d+\.\d+$/.test(version) || ids.length !== 3 || new Set(ids).size !== 3 || ids.some(id => !/^\d+$/.test(id))) {
        throw new Error("Meta requires a version such as vXX.0 and exactly three distinct numeric account IDs.");
    }
    return { token, version, ids };
}
export function actionValue(value: unknown, action: string): number {
    if (value === undefined)
        return 0;
    const entries = list(value).map(record).filter(entry => entry.action_type === action);
    if (entries.length > 1)
        throw new Error("Meta returned duplicate purchase metrics.");
    return entries[0] ? amount(entries[0].value) : 0;
}
export async function fetchMetaRows(config: MetaConfig, id: string, edge: string, params: Record<string, string>, fetcher: typeof fetch = fetch) {
    if (!config.ids.includes(id) || !/^\d+$/.test(id))
        throw new Error("Account is outside the configured allowlist.");
    if (!["campaigns", "adsets", "ads", "insights", "adspixels", "adcreatives", "promote_pages", "customaudiences"].includes(edge))
        throw new Error("Unsupported Meta reporting endpoint.");
    const url = new URL(`https://graph.facebook.com/${config.version}/act_${id}/${edge}`);
    for (const [key, value] of Object.entries(params))
        url.searchParams.set(key, value);
    url.searchParams.set("limit", "100");
    const headers = { Authorization: `Bearer ${config.token}` };
    const rows: unknown[] = [];
    const cursors = new Set<string>();
    for (let page = 0; page < 20; page++) {
        const response = await fetcher(url.toString(), { headers, cache: "no-store", signal: AbortSignal.timeout(20000), redirect: "error" });
        const payload = record(await providerJson(response, `Meta ${edge}`));
        rows.push(...list(payload.data));
        if (rows.length > 2000)
            throw new Error(`Meta ${edge} exceeds the 2,000-item limit; no partial results are shown.`);
        const paging = payload.paging === undefined ? null : record(payload.paging);
        if (!paging?.next)
            return rows;
        const cursor = text(record(paging.cursors).after);
        if (cursors.has(cursor))
            throw new Error(`Meta ${edge} returned a repeated pagination cursor.`);
        cursors.add(cursor);
        url.searchParams.set("after", cursor);
    }
    throw new Error(`Meta ${edge} exceeds the 20-page limit; no partial results are shown.`);
}
export function metaAttribution(period: Period) {
    return {
        time_range: JSON.stringify(period),
        action_attribution_windows: JSON.stringify(["7d_click", "1d_view"]),
        action_report_time: "impression"
    };
}
export async function resolveMetaPeriod(config: MetaConfig, id: string, period: Period | null, now = new Date(), fetcher: typeof fetch = fetch): Promise<Period> {
    if (!config.ids.includes(id) || !/^\d+$/.test(id))
        throw new Error("Account is outside the configured allowlist.");
    if (period)
        return period;
    const response = await fetcher(`https://graph.facebook.com/${config.version}/act_${id}?fields=id,created_time`, {
        headers: { Authorization: `Bearer ${config.token}` }, cache: "no-store", redirect: "error", signal: AbortSignal.timeout(20000)
    });
    const account = record(await providerJson(response, "Meta account"));
    if (text(account.id) !== `act_${id}`)
        throw new Error("Meta returned a different account than requested.");
    const created = text(account.created_time).slice(0, 10);
    if (!validCalendarDate(created))
        throw new Error("Meta returned an invalid account creation date.");
    const end = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - 1)).toISOString().slice(0, 10);
    if (created > end)
        throw new Error("No completed lifetime reporting dates are available for this account.");
    return { since: created, until: end };
}
export function parseMetaReport(id: string, metadata: unknown, insights: unknown): AccountReport {
    const account = record(metadata);
    if (text(account.id) !== `act_${id}`)
        throw new Error("Meta returned a different account than requested.");
    const payload = record(insights);
    const rows = list(payload.data);
    if (rows.length > 1)
        throw new Error("Expected one account-level Meta reporting row.");
    const row = rows[0] === undefined ? null : record(rows[0]);
    const spend = row ? amount(row.spend) : 0;
    // Website-only purchase count and value avoid double-counting Meta's overlapping action types.
    const purchases = row ? actionValue(row.actions, "offsite_conversion.fb_pixel_purchase") : 0;
    const purchaseValue = row ? actionValue(row.action_values, "offsite_conversion.fb_pixel_purchase") : 0;
    return {
        id, name: text(account.name), currency: text(account.currency),
        timezone: text(account.timezone_name), status: amount(account.account_status),
        spend, purchases, purchaseValue,
        roas: spend > 0 ? purchaseValue / spend : null,
        cpa: purchases > 0 ? spend / purchases : null
    };
}
export async function fetchMetaAccount(config: MetaConfig, id: string, period: Period, fetcher = fetch) {
    if (!config.ids.includes(id))
        throw new Error("Account is outside the configured allowlist.");
    const base = `https://graph.facebook.com/${config.version}/act_${id}`;
    const headers = { Authorization: `Bearer ${config.token}` };
    const query = new URLSearchParams({
        fields: "spend,actions,action_values",
        level: "account",
        time_range: JSON.stringify(period),
        action_attribution_windows: JSON.stringify(["7d_click", "1d_view"]),
        action_report_time: "impression",
        limit: "1"
    });
    const [metadata, insights] = await Promise.all([
        fetcher(`${base}?fields=id,name,currency,timezone_name,account_status`, {
            headers, cache: "no-store", signal: AbortSignal.timeout(20000), redirect: "error"
        }).then(response => accountResponseJson(response, id, "account details")),
        fetcher(`${base}/insights?${query}`, {
            headers, cache: "no-store", signal: AbortSignal.timeout(20000), redirect: "error"
        }).then(response => accountResponseJson(response, id, "Insights"))
    ]);
    return parseMetaReport(id, metadata, insights);
}
