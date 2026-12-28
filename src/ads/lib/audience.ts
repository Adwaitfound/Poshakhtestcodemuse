import { actionValue,fetchMetaRows,metaAttribution,type MetaConfig } from "./meta";
import { amount,list,providerJson,record,text,type Period } from "./reporting";
export type AudienceRow = {
    dimensions: string[];
    impressions: number;
    spend: number;
    purchases: number | null;
    value: number | null;
};
export type AudienceSection = {
    status: "connected";
    rows: AudienceRow[];
} | {
    status: "error";
    message: string;
};
export type AudienceReport = {
    accountId: string;
    accountName: string;
    currency: string;
    timezone: string;
    campaign: {
        id: string;
        name: string;
    } | null;
    ageGender: AudienceSection;
    country: AudienceSection;
    region: AudienceSection;
};
function safeFailure(error: unknown) {
    console.error("Ads audience reporting failed", { type: error instanceof Error ? error.name : "Unknown" });
    return error instanceof Error && !["TypeError", "SyntaxError", "TimeoutError", "AbortError"].includes(error.name)
        ? error.message : "Meta could not be reached or returned invalid data. Retry and check the connection.";
}
export async function fetchAudience(config: MetaConfig, accountId: string, campaignId: string | null, period: Period, fetcher: typeof fetch = fetch): Promise<AudienceReport> {
    if (!config.ids.includes(accountId) || !/^\d+$/.test(accountId))
        throw new Error("Account is outside the configured allowlist.");
    if (campaignId !== null && !/^\d+$/.test(campaignId))
        throw new Error("Invalid campaign ID.");
    const headers = { Authorization: `Bearer ${config.token}` };
    const options = { headers, cache: "no-store" as const, signal: AbortSignal.timeout(20000), redirect: "error" as const };
    const base = `https://graph.facebook.com/${config.version}`;
    const account = record(await fetcher(`${base}/act_${accountId}?fields=id,name,currency,timezone_name`, options)
        .then(response => providerJson(response, "Meta account")));
    if (text(account.id) !== `act_${accountId}`)
        throw new Error("Meta returned a different account than requested.");
    let campaign: AudienceReport["campaign"] = null;
    if (campaignId !== null) {
        const data = record(await fetcher(`${base}/${campaignId}?fields=id,name,account_id`, {
            ...options, signal: AbortSignal.timeout(20000)
        }).then(response => providerJson(response, "Meta campaign")));
        if (text(data.id) !== campaignId || text(data.account_id) !== accountId) {
            throw new Error("Campaign does not belong to the selected account.");
        }
        campaign = { id: campaignId, name: text(data.name) };
    }
    async function section(dimensions: string[]): Promise<AudienceSection> {
        try {
            const params: Record<string, string> = {
                ...metaAttribution(period),
                level: campaignId ? "campaign" : "account",
                fields: `${campaignId ? "campaign_id," : ""}spend,impressions,actions,action_values`,
                breakdowns: dimensions.join(",")
            };
            if (campaignId)
                params.filtering = JSON.stringify([{ field: "campaign.id", operator: "EQUAL", value: campaignId }]);
            const rows = await fetchMetaRows(config, accountId, "insights", params, fetcher);
            const hasAction = (field: "actions" | "action_values") => rows.some(item => {
                const value = record(item)[field];
                return value !== undefined && list(value).some(entry => record(entry).action_type === "offsite_conversion.fb_pixel_purchase");
            });
            const regionBreakdown = dimensions.includes("region");
            const purchasesAvailable = !regionBreakdown && hasAction("actions");
            const valueAvailable = !regionBreakdown && hasAction("action_values");
            const seen = new Set<string>();
            const parsed = rows.map(item => {
                const row = record(item);
                if (campaignId && text(row.campaign_id) !== campaignId)
                    throw new Error("Meta returned insights for a different campaign.");
                const labels = dimensions.map(key => text(row[key]));
                const key = JSON.stringify(labels);
                if (seen.has(key))
                    throw new Error("Meta returned duplicate audience breakdown rows.");
                seen.add(key);
                return {
                    dimensions: labels,
                    impressions: amount(row.impressions),
                    spend: amount(row.spend),
                    purchases: purchasesAvailable ? actionValue(row.actions, "offsite_conversion.fb_pixel_purchase") : null,
                    value: valueAvailable ? actionValue(row.action_values, "offsite_conversion.fb_pixel_purchase") : null
                };
            });
            return { status: "connected", rows: parsed.sort((a, b) => b.spend - a.spend) };
        }
        catch (error) {
            return { status: "error", message: safeFailure(error) };
        }
    }
    const [ageGender, country, region] = await Promise.all([
        section(["age", "gender"]), section(["country"]), section(["country", "region"])
    ]);
    return {
        accountId, accountName: text(account.name), currency: text(account.currency), timezone: text(account.timezone_name),
        campaign, ageGender, country, region
    };
}
