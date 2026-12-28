import { targetingTypes,type CellResult,type Interest,type TargetingType } from "./audience-lab";
import { validCalendarDate } from "./dates";
import { accountResponseJson,type MetaConfig } from "./meta";
import { amount,list,record,text,type Period } from "./reporting";
function accountAllowed(config: MetaConfig, account: string) {
    if (!config.ids.includes(account) || !["1556543769812764", "3802939053359868"].includes(account))
        throw new Error("Choose an approved test account.");
}
async function get(config: MetaConfig, account: string, path: string, params: Record<string, string>, fetcher: typeof fetch) {
    const url = new URL(`https://graph.facebook.com/${config.version}/${path}`);
    for (const [key, value] of Object.entries(params))
        url.searchParams.set(key, value);
    return record(await accountResponseJson(await fetcher(url.toString(), {
        headers: { Authorization: `Bearer ${config.token}` }, cache: "no-store", redirect: "error", signal: AbortSignal.timeout(20000)
    }), account, "audience testing read"));
}
function purchaseMetric(value: unknown, action: string) {
    if (value === undefined || value === null)
        return null;
    const rows = list(value).map(record).filter(row => row.action_type === action);
    if (rows.length > 1)
        throw new Error("Meta returned duplicate website purchase metrics.");
    return rows.length ? amount(rows[0]!.value) : 0;
}
export async function searchTestInterests(config: MetaConfig, account: string, query: string, fetcher: typeof fetch = fetch, type: TargetingType = "interests"): Promise<Interest[]> {
    accountAllowed(config, account);
    const term = query.trim();
    if (term.length < 2 || term.length > 80 || /[\u0000-\u001f]/.test(term))
        throw new Error("Enter an interest search of 2-80 characters.");
    if (!targetingTypes.includes(type))
        throw new Error("Choose a supported detailed-targeting category.");
    const payload = await get(config, account, `act_${account}/targetingsearch`, { limit_type: type, q: term, limit: "25" }, fetcher);
    return list(payload.data).map(value => {
        const row = record(value), id = text(row.id), name = text(row.name);
        if (!/^\d{1,30}$/.test(id) || name.length > 300)
            throw new Error("Meta returned an invalid interest.");
        const path = row.path === undefined ? undefined : list(row.path).map(text);
        if (path && (path.length > 20 || path.some(part => part.length > 300)))
            throw new Error("Meta returned an invalid targeting path.");
        if (row.description !== undefined && (typeof row.description !== "string" || row.description.length > 2000))
            throw new Error("Meta returned an invalid targeting description.");
        return { id, name, type, ...(path ? { path } : {}),
            ...(typeof row.description === "string" ? { description: row.description } : {}) };
    });
}
export async function fetchTestResults(config: MetaConfig, account: string, cells: {
    key: string;
    id: string;
}[], period: Period, fetcher: typeof fetch = fetch): Promise<CellResult[]> {
    accountAllowed(config, account);
    if (!cells.length || cells.length > 10 || new Set(cells.map(cell => cell.id)).size !== cells.length ||
        new Set(cells.map(cell => cell.key)).size !== cells.length ||
        cells.some(cell => !/^\d{1,30}$/.test(cell.id) || !/^[a-z0-9-]{1,80}$/.test(cell.key)))
        throw new Error("Map 1-10 distinct ad-set IDs to distinct test cells.");
    const days = (Date.parse(period.until) - Date.parse(period.since)) / 86400000;
    const yesterday = new Date(Date.now() - 86400000).toISOString().slice(0, 10);
    if (!validCalendarDate(period.since) || !validCalendarDate(period.until) || days < 0 || days > 89 || period.until > yesterday) {
        throw new Error("Choose 1-90 completed UTC-calendar reporting dates.");
    }
    const metadata = await get(config, account, `act_${account}`, { fields: "id,currency,timezone_name" }, fetcher);
    if (metadata.id !== `act_${account}` || metadata.currency !== "INR" || metadata.timezone_name !== "Asia/Kolkata")
        throw new Error("Testing requires an INR account in India time.");
    const results: CellResult[] = [];
    for (const cell of cells) {
        const adset = await get(config, account, cell.id, {
            fields: "id,account_id,name,campaign_id,daily_budget,targeting,attribution_spec,optimization_goal"
        }, fetcher);
        if (adset.id !== cell.id || adset.account_id !== account)
            throw new Error("Meta did not verify ad-set ownership.");
        const payload = await get(config, account, `${cell.id}/insights`, {
            fields: "adset_id,spend,actions,action_values", time_range: JSON.stringify(period),
            action_attribution_windows: JSON.stringify(["7d_click"]), action_report_time: "impression", limit: "2"
        }, fetcher);
        const rows = list(payload.data);
        if (rows.length > 1 || (payload.paging && record(payload.paging).next))
            throw new Error("Incomplete or unexpected test insights. No partial leaderboard is shown.");
        const row = rows.length ? record(rows[0]) : null;
        if (row && row.adset_id !== cell.id)
            throw new Error("Meta returned insights for a different ad set.");
        results.push({ ...cell, name: text(adset.name), campaign: text(adset.campaign_id),
            spend: row ? amount(row.spend) : null,
            purchases: row ? purchaseMetric(row.actions, "offsite_conversion.fb_pixel_purchase") : null,
            value: row ? purchaseMetric(row.action_values, "offsite_conversion.fb_pixel_purchase") : null,
            dailyBudget: adset.daily_budget === undefined ? null : amount(adset.daily_budget) / 100,
            targeting: JSON.stringify(adset.targeting ?? null, null, 2),
            attribution: JSON.stringify(adset.attribution_spec ?? null), optimization: text(adset.optimization_goal) });
    }
    return results;
}
