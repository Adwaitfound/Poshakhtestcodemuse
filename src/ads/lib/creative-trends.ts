import { validCalendarDate } from "./dates";
import { fetchMetaAccount,fetchMetaRows,metaAttribution,type MetaConfig } from "./meta";
import { amount,list,record,text,type Period } from "./reporting";
export type CreativeDay = {
    date: string;
    spend: number;
    purchases: number | null;
    value: number | null;
    impressions: number;
    reach: number | null;
    frequency: number | null;
};
export type AccountTrendDay = CreativeDay;
export type CreativeEvidence = {
    adId: string;
    adName: string;
    campaignId: string;
    campaignName: string;
    status: string;
    creativeId: string | null;
    creativeName: string;
    thumbnail: string | null;
    days: CreativeDay[];
    previousDays: CreativeDay[];
};
function optionalAction(value: unknown, action: string): number | null {
    if (value === undefined || value === null)
        return null;
    const rows = list(value).map(record).filter(row => row.action_type === action);
    if (rows.length > 1)
        throw new Error("Meta returned duplicate purchase metrics.");
    return rows.length ? amount(rows[0]!.value) : 0;
}
function id(value: unknown) {
    const result = text(value);
    if (!/^\d{1,30}$/.test(result))
        throw new Error("Meta returned an invalid object ID.");
    return result;
}
function safeThumbnail(value: unknown) {
    if (value == null || value === "")
        return null;
    const raw = text(value);
    try {
        const url = new URL(raw);
        if (url.protocol === "https:" && !url.username && !url.password &&
            ![...url.searchParams.keys()].some(key => /token/i.test(key)) &&
            (url.hostname === "fbcdn.net" || url.hostname.endsWith(".fbcdn.net") ||
                url.hostname === "facebook.com" || url.hostname.endsWith(".facebook.com")))
            return url.toString();
    }
    catch {
        return null;
    }
    return null;
}
export function assembleCreativeEvidence(adRows: unknown[], insightRows: unknown[], period: Period, previousRows: unknown[] = []): CreativeEvidence[] {
    const ads = new Map<string, Omit<CreativeEvidence, "days" | "previousDays">>();
    for (const raw of adRows) {
        const row = record(raw), adId = id(row.id), campaign = record(row.campaign), creative = row.creative == null ? null : record(row.creative);
        if (ads.has(adId))
            throw new Error("Meta returned duplicate ads.");
        ads.set(adId, {
            adId, adName: text(row.name), campaignId: id(row.campaign_id),
            campaignName: campaign.name == null ? "(Campaign name unavailable)" : text(campaign.name),
            status: text(row.effective_status),
            creativeId: creative ? id(creative.id) : null,
            creativeName: creative && typeof creative.name === "string" && creative.name.trim() ? creative.name : "(Creative name unavailable)",
            thumbnail: creative ? safeThumbnail(creative.thumbnail_url) ?? safeThumbnail(creative.image_url) : null,
        });
    }
    function parseDays(rows: unknown[], selected: Period) {
        const days = new Map<string, CreativeDay[]>(), seen = new Set<string>();
        for (const raw of rows) {
            const row = record(raw), adId = id(row.ad_id), date = text(row.date_start);
            if (!ads.has(adId))
                continue;
            if (!validCalendarDate(date) || row.date_stop !== date || date < selected.since || date > selected.until) {
                throw new Error("Meta returned a creative trend outside the selected dates.");
            }
            const key = `${adId}:${date}`;
            if (seen.has(key))
                throw new Error("Meta returned duplicate daily creative results.");
            seen.add(key);
            const spend = amount(row.spend), impressions = amount(row.impressions);
            const reach = row.reach == null ? null : amount(row.reach);
            const frequency = row.frequency == null ? null : amount(row.frequency);
            if (reach !== null && !Number.isSafeInteger(reach) || !Number.isSafeInteger(impressions)) {
                throw new Error("Meta returned invalid impression or reach data.");
            }
            const list = days.get(adId) ?? [];
            list.push({ date, spend, purchases: optionalAction(row.actions, "offsite_conversion.fb_pixel_purchase"),
                value: optionalAction(row.action_values, "offsite_conversion.fb_pixel_purchase"), impressions, reach, frequency });
            days.set(adId, list);
        }
        return days;
    }
    const currentDays = parseDays(insightRows, period), olderDays = parseDays(previousRows, previousEqualPeriod(period));
    const sorted = (rows: CreativeDay[] | undefined) => (rows ?? []).sort((a, b) => a.date.localeCompare(b.date));
    return [...ads.values()].map(ad => ({ ...ad, days: sorted(currentDays.get(ad.adId)),
        previousDays: sorted(olderDays.get(ad.adId)) }));
}
export function assembleAccountTrend(rows: unknown[], period: Period): AccountTrendDay[] {
    const seen = new Set<string>();
    return rows.map(raw => {
        const row = record(raw), date = text(row.date_start);
        if (!validCalendarDate(date) || row.date_stop !== date || date < period.since || date > period.until || seen.has(date)) {
            throw new Error("Meta returned an invalid or duplicate account trend date.");
        }
        seen.add(date);
        const impressions = amount(row.impressions), reach = row.reach == null ? null : amount(row.reach);
        if (!Number.isSafeInteger(impressions) || reach !== null && !Number.isSafeInteger(reach))
            throw new Error("Meta returned invalid account reach or impression data.");
        return { date, spend: amount(row.spend), purchases: optionalAction(row.actions, "offsite_conversion.fb_pixel_purchase"),
            value: optionalAction(row.action_values, "offsite_conversion.fb_pixel_purchase"), impressions, reach,
            frequency: row.frequency == null ? null : amount(row.frequency) };
    }).sort((a, b) => a.date.localeCompare(b.date));
}
export function totalCreativeMetrics(rows: CreativeDay[]) {
    if (!rows.length)
        return null;
    const purchases = rows.every(row => row.purchases !== null) ? rows.reduce((sum, row) => sum + row.purchases!, 0) : null;
    const value = rows.every(row => row.value !== null) ? rows.reduce((sum, row) => sum + row.value!, 0) : null;
    const spend = rows.reduce((sum, row) => sum + row.spend, 0);
    return { spend, purchases, value, roas: spend > 0 && value !== null ? value / spend : null,
        cpa: purchases !== null && purchases > 0 ? spend / purchases : null };
}
export function previousEqualPeriod(period: Period): Period {
    const start = new Date(`${period.since}T00:00:00Z`);
    const end = new Date(`${period.until}T00:00:00Z`);
    const days = Math.round((end.getTime() - start.getTime()) / 86400000) + 1;
    if (!Number.isInteger(days) || days < 1 || days > 90)
        throw new Error("Trend comparisons support 1-90 calendar days.");
    end.setUTCDate(end.getUTCDate() - days);
    start.setUTCDate(start.getUTCDate() - days);
    return { since: start.toISOString().slice(0, 10), until: end.toISOString().slice(0, 10) };
}
export function percentChange(current: number, previous: number) {
    if (previous <= 0)
        return null;
    return ((current - previous) / previous) * 100;
}
export async function fetchCreativeTrendReport(config: MetaConfig, account: string, period: Period, fetcher: typeof fetch = fetch) {
    if (!config.ids.includes(account) || !/^\d+$/.test(account))
        throw new Error("Account is outside the configured allowlist.");
    const previous = previousEqualPeriod(period);
    const metadata = await fetchMetaAccount(config, account, period, fetcher);
    const ads = await fetchMetaRows(config, account, "ads", {
        filtering: JSON.stringify([{ field: "effective_status", operator: "IN",
                value: ["ACTIVE", "PAUSED", "ARCHIVED", "DELETED", "ADSET_PAUSED", "CAMPAIGN_PAUSED",
                    "PENDING_REVIEW", "DISAPPROVED", "PREAPPROVED", "PENDING_BILLING_INFO", "IN_PROCESS", "WITH_ISSUES"] }]),
        fields: "id,name,effective_status,campaign_id,campaign{name},creative{id,name,image_url,thumbnail_url}"
    }, fetcher);
    const fields = "ad_id,date_start,date_stop,spend,impressions,reach,frequency,actions,action_values";
    const [insights, previousInsights, accountDays, previousAccountDays] = await Promise.all([
        fetchMetaRows(config, account, "insights", { ...metaAttribution(period), level: "ad", time_increment: "1", fields }, fetcher),
        fetchMetaRows(config, account, "insights", { ...metaAttribution(previous), level: "ad", time_increment: "1", fields }, fetcher),
        fetchMetaRows(config, account, "insights", { ...metaAttribution(period), level: "account", time_increment: "1",
            fields: "date_start,date_stop,spend,impressions,reach,frequency,actions,action_values" }, fetcher),
        fetchMetaRows(config, account, "insights", { ...metaAttribution(previous), level: "account", time_increment: "1",
            fields: "date_start,date_stop,spend,impressions,reach,frequency,actions,action_values" }, fetcher)
    ]);
    return {
        accountName: metadata.name, currency: metadata.currency, timezone: metadata.timezone,
        previous, rows: assembleCreativeEvidence(ads, insights, period, previousInsights),
        accountDays: assembleAccountTrend(accountDays, period), previousAccountDays: assembleAccountTrend(previousAccountDays, previous)
    };
}
