import { actionValue,fetchMetaRows,metaAttribution,type MetaConfig } from "./meta";
import { amount,providerJson,record,text,type Period } from "./reporting";
type Performance = {
    spend: number;
    purchases: number;
    value: number;
};
export const campaignStatusFilter = JSON.stringify([{ field: "effective_status", operator: "IN", value: [
            "ACTIVE", "PAUSED", "DELETED", "ARCHIVED", "CAMPAIGN_PAUSED", "ADSET_PAUSED",
            "PENDING_REVIEW", "DISAPPROVED", "PREAPPROVED", "PENDING_BILLING_INFO", "IN_PROCESS", "WITH_ISSUES"
        ] }]);
export type ExplorerCreative = {
    id: string;
    name: string | null;
    title: string | null;
    body: string | null;
    thumbnail: string | null;
    videoId: string | null;
};
export type ExplorerAd = {
    id: string;
    name: string;
    status: string;
    campaignId: string;
    creative: ExplorerCreative | null;
    performance: Performance | null;
};
export type ExplorerCampaign = {
    id: string;
    name: string;
    status: string;
    objective: string;
    performance: Performance | null;
    ads: ExplorerAd[];
};
export type ExplorerReport = {
    accountId: string;
    accountName: string;
    currency: string;
    timezone: string;
    campaigns: ExplorerCampaign[];
    unmatchedAds: number;
    unmatchedCampaignInsights: number;
    unmatchedAdInsights: number;
};
function optionalText(value: unknown): string | null {
    if (value === undefined || value === null || value === "")
        return null;
    return text(value);
}
function numericId(value: unknown): string {
    const id = text(value);
    if (!/^\d+$/.test(id))
        throw new Error("Meta returned an invalid object ID.");
    return id;
}
function thumbnail(value: unknown): string | null {
    const candidate = optionalText(value);
    if (!candidate)
        return null;
    try {
        const url = new URL(candidate);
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
function performanceMap(rows: unknown[], key: "campaign_id" | "ad_id"): Map<string, Performance> {
    const results = new Map<string, Performance>();
    for (const item of rows) {
        const row = record(item);
        const id = numericId(row[key]);
        if (results.has(id))
            throw new Error("Meta returned duplicate insight rows.");
        results.set(id, {
            spend: amount(row.spend),
            purchases: actionValue(row.actions, "offsite_conversion.fb_pixel_purchase"),
            value: actionValue(row.action_values, "offsite_conversion.fb_pixel_purchase")
        });
    }
    return results;
}
export async function fetchExplorer(config: MetaConfig, id: string, period: Period, fetcher: typeof fetch = fetch): Promise<ExplorerReport> {
    if (!config.ids.includes(id) || !/^\d+$/.test(id))
        throw new Error("Account is outside the configured allowlist.");
    const attribution = metaAttribution(period);
    const filtering = campaignStatusFilter;
    const base = `https://graph.facebook.com/${config.version}/act_${id}`;
    const [accountPayload, campaignRows, adRows, campaignInsights, adInsights] = await Promise.all([
        fetcher(`${base}?fields=id,name,currency,timezone_name`, {
            headers: { Authorization: `Bearer ${config.token}` }, cache: "no-store", signal: AbortSignal.timeout(20000), redirect: "error"
        }).then(response => providerJson(response, "Meta account")),
        fetchMetaRows(config, id, "campaigns", { filtering, fields: "id,name,effective_status,objective" }, fetcher),
        fetchMetaRows(config, id, "ads", { filtering, fields: "id,name,campaign_id,effective_status,creative{id,name,title,body,image_url,thumbnail_url,video_id}" }, fetcher),
        fetchMetaRows(config, id, "insights", { ...attribution, level: "campaign", fields: "campaign_id,spend,actions,action_values" }, fetcher),
        fetchMetaRows(config, id, "insights", { ...attribution, level: "ad", fields: "ad_id,spend,actions,action_values" }, fetcher)
    ]);
    const account = record(accountPayload);
    if (text(account.id) !== `act_${id}`)
        throw new Error("Meta returned a different account than requested.");
    const campaignMetrics = performanceMap(campaignInsights, "campaign_id");
    const adMetrics = performanceMap(adInsights, "ad_id");
    const campaigns = new Map<string, ExplorerCampaign>();
    for (const item of campaignRows) {
        const row = record(item);
        const campaignId = numericId(row.id);
        if (campaigns.has(campaignId))
            throw new Error("Meta returned duplicate campaigns.");
        campaigns.set(campaignId, {
            id: campaignId, name: text(row.name), status: text(row.effective_status), objective: text(row.objective),
            performance: campaignMetrics.get(campaignId) ?? null, ads: []
        });
    }
    let unmatchedAds = 0;
    const seenAds = new Set<string>();
    for (const item of adRows) {
        const row = record(item);
        const adId = numericId(row.id);
        if (seenAds.has(adId))
            throw new Error("Meta returned duplicate ads.");
        seenAds.add(adId);
        const campaignId = numericId(row.campaign_id);
        const campaign = campaigns.get(campaignId);
        if (!campaign) {
            unmatchedAds++;
            continue;
        }
        const raw = row.creative === undefined || row.creative === null ? null : record(row.creative);
        const creative = raw ? {
            id: numericId(raw.id), name: optionalText(raw.name), title: optionalText(raw.title), body: optionalText(raw.body),
            thumbnail: thumbnail(raw.thumbnail_url) ?? thumbnail(raw.image_url), videoId: optionalText(raw.video_id)
        } : null;
        campaign.ads.push({ id: adId, name: text(row.name), status: text(row.effective_status), campaignId, creative, performance: adMetrics.get(adId) ?? null });
    }
    return {
        accountId: id, accountName: text(account.name), currency: text(account.currency), timezone: text(account.timezone_name),
        campaigns: [...campaigns.values()].sort((a, b) => (b.performance?.spend ?? 0) - (a.performance?.spend ?? 0)),
        unmatchedAds,
        unmatchedCampaignInsights: [...campaignMetrics.keys()].filter(key => !campaigns.has(key)).length,
        unmatchedAdInsights: [...adMetrics.keys()].filter(key => !seenAds.has(key)).length
    };
}
