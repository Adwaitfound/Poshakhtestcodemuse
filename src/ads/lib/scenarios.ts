import { actionValue,fetchMetaRows,metaAttribution,type MetaConfig } from "./meta";
import { amount,list,providerJson,record,text,type Period } from "./reporting";
import type { History } from "./scenario-math";
export type HistoryResult = {
    status: "connected";
    data: History;
} | {
    status: "error";
    message: string;
};
export function previousPeriod(period: Period): Period {
    const end = new Date(`${period.since}T00:00:00Z`);
    const duration = Math.round((Date.parse(`${period.until}T00:00:00Z`) - end.getTime()) / 86400000) + 1;
    end.setUTCDate(end.getUTCDate() - 1);
    const start = new Date(end);
    start.setUTCDate(start.getUTCDate() - duration + 1);
    return { since: start.toISOString().slice(0, 10), until: end.toISOString().slice(0, 10) };
}
export async function fetchIndiaHistory(config: MetaConfig, id: string, period: Period, fetcher: typeof fetch = fetch): Promise<History> {
    const rows = await fetchMetaRows(config, id, "insights", {
        ...metaAttribution(period), level: "account", breakdowns: "country",
        fields: "spend,actions,action_values"
    }, fetcher);
    const india = rows.map(record).filter(row => text(row.country).toUpperCase() === "IN");
    if (india.length > 1)
        throw new Error("Meta returned duplicate India insight rows.");
    if (!india[0])
        throw new Error("Meta returned no India reporting row for this period.");
    const row = india[0];
    const hasPurchase = (value: unknown) => value !== undefined &&
        list(value).some(item => record(item).action_type === "offsite_conversion.fb_pixel_purchase");
    return {
        period, spend: amount(row.spend),
        purchases: hasPurchase(row.actions) ? actionValue(row.actions, "offsite_conversion.fb_pixel_purchase") : null,
        value: hasPurchase(row.action_values) ? actionValue(row.action_values, "offsite_conversion.fb_pixel_purchase") : null
    };
}
export async function fetchScenarioAccount(config: MetaConfig, id: string, fetcher: typeof fetch = fetch) {
    if (!config.ids.includes(id) || !/^\d+$/.test(id))
        throw new Error("Account is outside the configured allowlist.");
    const response = await fetcher(`https://graph.facebook.com/${config.version}/act_${id}?fields=id,name,currency,timezone_name`, {
        headers: { Authorization: `Bearer ${config.token}` }, cache: "no-store", redirect: "error", signal: AbortSignal.timeout(20000)
    });
    const account = record(await providerJson(response, "Meta account"));
    if (text(account.id) !== `act_${id}`)
        throw new Error("Meta returned a different account than requested.");
    return { name: text(account.name), currency: text(account.currency), timezone: text(account.timezone_name) };
}
