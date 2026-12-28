import { independentLabPlan,type LabPlan } from "./audience-lab";
import { validCalendarDate } from "./dates";
import { campaignStatusFilter } from "./explorer";
import { accountResponseJson,actionValue,fetchMetaRows,metaAttribution,type MetaConfig } from "./meta";
import { amount,record,text,type Period } from "./reporting";
export type GrowthMetrics = {
    spend: number;
    purchases: number;
    value: number;
    carts: number | null;
    roas: number | null;
    cpa: number | null;
};
export type GrowthEntity = {
    level: "campaign" | "adset" | "ad";
    id: string;
    name: string;
    status: string;
    objective: string;
    campaign: string;
    adset?: string;
    creative?: {
        id: string;
        name: string;
    };
    dailyBudget: number | null;
    recent: GrowthMetrics;
    previous: GrowthMetrics;
    month: GrowthMetrics;
};
export type GrowthEvidence = {
    account: string;
    accountName: string;
    fetchedAt: string;
    windows: {
        recent: Period;
        previous: Period;
        month: Period;
    };
    entities: GrowthEntity[];
    attribution: string;
};
export function growthWindows(now = new Date()) {
    const end = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - 1));
    const date = (offset: number) => new Date(end.getTime() - offset * 86400000).toISOString().slice(0, 10);
    return { recent: { since: date(6), until: date(0) }, previous: { since: date(13), until: date(7) },
        month: { since: date(29), until: date(0) } };
}
function id(value: unknown) {
    const result = text(value);
    if (!/^\d{1,30}$/.test(result))
        throw new Error("Meta returned an invalid growth object ID.");
    return result;
}
function empty(): GrowthMetrics { return { spend: 0, purchases: 0, value: 0, carts: null, roas: null, cpa: null }; }
function metrics(rows: Record<string, unknown>[], period: Period): GrowthMetrics {
    const result = empty();
    for (const row of rows) {
        const date = text(row.date_start);
        if (date < period.since || date > period.until)
            continue;
        result.spend += amount(row.spend);
        result.purchases += actionValue(row.actions, "offsite_conversion.fb_pixel_purchase");
        result.value += actionValue(row.action_values, "offsite_conversion.fb_pixel_purchase");
        if (Array.isArray(row.actions) && row.actions.some(item => record(item).action_type === "offsite_conversion.fb_pixel_add_to_cart")) {
            result.carts = (result.carts ?? 0) + actionValue(row.actions, "offsite_conversion.fb_pixel_add_to_cart");
        }
    }
    result.roas = result.spend > 0 ? result.value / result.spend : null;
    result.cpa = result.purchases > 0 ? result.spend / result.purchases : null;
    return result;
}
export function assembleGrowthEvidence(account: string, accountName: string, campaigns: unknown[], adsets: unknown[], ads: unknown[], daily: unknown[], now = new Date()): GrowthEvidence {
    const windows = growthWindows(now);
    function map(rows: unknown[]) {
        const result = new Map<string, Record<string, unknown>>();
        for (const raw of rows) {
            const row = record(raw), key = id(row.id);
            if (result.has(key))
                throw new Error("Meta returned duplicate growth metadata.");
            result.set(key, row);
        }
        return result;
    }
    const campaignMap = map(campaigns), adsetMap = map(adsets), adMap = map(ads);
    for (const row of adsetMap.values()) {
        if (!campaignMap.has(id(row.campaign_id)))
            throw new Error("Ad-set parent metadata is missing; growth analysis blocked.");
    }
    for (const row of adMap.values()) {
        const parent = adsetMap.get(id(row.adset_id));
        if (!parent || parent.campaign_id !== row.campaign_id)
            throw new Error("Ad parent metadata is incomplete or inconsistent.");
    }
    const grouped = new Map<string, Record<string, unknown>[]>();
    const seen = new Set<string>();
    for (const raw of daily) {
        const row = record(raw), adId = id(row.ad_id), date = text(row.date_start), ad = adMap.get(adId);
        if (!validCalendarDate(date) || row.date_stop !== date || date < windows.month.since || date > windows.month.until ||
            seen.has(`${adId}:${date}`) || !ad || ad.campaign_id !== row.campaign_id || ad.adset_id !== row.adset_id) {
            throw new Error("Daily insights are duplicate, unmatched or outside the requested dates. No partial growth analysis.");
        }
        seen.add(`${adId}:${date}`);
        for (const key of [`ad:${adId}`, `adset:${id(row.adset_id)}`, `campaign:${id(row.campaign_id)}`]) {
            const rows = grouped.get(key) ?? [];
            rows.push(row);
            grouped.set(key, rows);
        }
    }
    const entities: GrowthEntity[] = [];
    for (const [level, rows] of [["campaign", campaignMap], ["adset", adsetMap], ["ad", adMap]] as const) {
        for (const [key, row] of rows) {
            const campaign = level === "campaign" ? key : id(row.campaign_id);
            const campaignRow = campaignMap.get(campaign)!;
            if (!["OUTCOME_SALES", "CONVERSIONS", "SALES"].includes(text(campaignRow.objective)))
                continue;
            const data = grouped.get(`${level}:${key}`) ?? [];
            const creative = row.creative == null ? null : record(row.creative);
            entities.push({ level, id: key, name: text(row.name), status: text(row.effective_status),
                objective: text(campaignRow.objective), campaign,
                ...(level === "ad" ? { adset: id(row.adset_id) } : {}),
                ...(creative ? { creative: { id: id(creative.id), name: typeof creative.name === "string" ? creative.name : "Unnamed creative" } } : {}),
                dailyBudget: row.daily_budget === undefined ? null : amount(row.daily_budget) / 100,
                recent: metrics(data, windows.recent), previous: metrics(data, windows.previous), month: metrics(data, windows.month) });
        }
    }
    return { account, accountName, fetchedAt: now.toISOString(), windows, entities,
        attribution: "7-day click / 1-day view, impression date; account timezone applies" };
}
export async function fetchGrowthEvidence(config: MetaConfig, account: string, fetcher: typeof fetch = fetch, now = new Date()) {
    if (!config.ids.includes(account) || !["1556543769812764", "3802939053359868"].includes(account))
        throw new Error("Choose an approved growth account.");
    const response = await fetcher(`https://graph.facebook.com/${config.version}/act_${account}?fields=id,name,currency,timezone_name`, {
        headers: { Authorization: `Bearer ${config.token}` }, cache: "no-store", redirect: "error", signal: AbortSignal.timeout(20000)
    });
    const metadata = record(await accountResponseJson(response, account, "growth account"));
    if (metadata.id !== `act_${account}` || metadata.currency !== "INR" || metadata.timezone_name !== "Asia/Kolkata")
        throw new Error("Growth evidence requires an INR account in India time.");
    const filtering = campaignStatusFilter;
    // Sequential reads limit bursts; all requested inventory and insights must complete.
    const campaigns = await fetchMetaRows(config, account, "campaigns", { filtering, fields: "id,name,effective_status,objective,daily_budget" }, fetcher);
    const adsets = await fetchMetaRows(config, account, "adsets", { filtering, fields: "id,name,campaign_id,effective_status,daily_budget" }, fetcher);
    const ads = await fetchMetaRows(config, account, "ads", { filtering, fields: "id,name,campaign_id,adset_id,effective_status,creative{id,name}" }, fetcher);
    const daily = await fetchMetaRows(config, account, "insights", {
        ...metaAttribution(growthWindows(now).month), level: "ad", time_increment: "1",
        fields: "ad_id,adset_id,campaign_id,date_start,date_stop,spend,actions,action_values"
    }, fetcher);
    return assembleGrowthEvidence(account, text(metadata.name), campaigns, adsets, ads, daily, now);
}
export type GrowthRules = {
    breakEvenRoas: number | null;
    minimumPurchases: number;
    trackingConfirmed: boolean;
};
export function assessGrowth(entity: GrowthEntity, rules: GrowthRules) {
    if ((rules.breakEvenRoas !== null && (!Number.isFinite(rules.breakEvenRoas) || rules.breakEvenRoas <= 0)) ||
        !Number.isInteger(rules.minimumPurchases) || rules.minimumPurchases < 5 || rules.minimumPurchases > 1000)
        throw new Error("Enter valid growth screening thresholds.");
    const { recent, previous, month } = entity;
    const declining = recent.roas !== null && previous.roas !== null && previous.roas > 0 &&
        recent.roas < previous.roas * 0.8;
    let direction = "Hold / gather evidence", reason = "Purchase volume is insufficient for this review threshold.";
    if (!month.spend) {
        direction = "Not delivering / no reported spend";
        reason = "No spend in the last 30 completed dates; scheduled objects are not proven performers.";
    }
    else if (entity.status !== "ACTIVE") {
        direction = "Historical benchmark only";
        reason = "This object is not effectively active. Do not treat historical ROAS as live scaling readiness.";
    }
    else if (recent.spend === 0) {
        direction = "Investigate delivery";
        reason = "Historical spend exists but no recent spend was reported.";
    }
    else if (declining) {
        direction = "Investigate performance decline";
        reason = "Recent seven-day ROAS is more than 20% below the preceding seven days. Check attribution, mix and creative before increasing spend.";
    }
    else if (rules.breakEvenRoas !== null && recent.roas !== null && recent.roas < rules.breakEvenRoas) {
        direction = "Investigate economics";
        reason = "Recent reported ROAS is below your entered break-even; this is not an automatic pause instruction.";
    }
    else if (month.purchases >= rules.minimumPurchases && recent.purchases >= 5 && previous.purchases >= 5) {
        if (!rules.trackingConfirmed || rules.breakEvenRoas === null) {
            direction = "Validate before scaling";
            reason = "Volume screen met, but tracking or break-even economics are not confirmed.";
        }
        else if ([recent, previous, month].every(metric => metric.roas !== null && metric.roas >= rules.breakEvenRoas!)) {
            direction = "Review a controlled scaling test";
            reason = "Active, above entered break-even across all three windows, with minimum volume. This is a heuristic, not proof of scalability or profit.";
        }
        else {
            direction = "Hold / verify repeatability";
            reason = "Not all comparison windows meet entered break-even.";
        }
    }
    const cartGap = month.carts !== null && month.carts >= 20 && month.carts >= 5 * Math.max(month.purchases, 1);
    return { direction, reason, declining, cartGap,
        missing: ["Frequency / unique reach and creative fatigue not measured here.", "Stock, returns, net margin and product mix require review.",
            "No causal lift, audience capacity or incremental scalability established."],
        roasChange: recent.roas !== null && previous.roas !== null && previous.roas > 0 ? (recent.roas / previous.roas - 1) * 100 : null };
}
export function carryGrowthBenchmark(plan: LabPlan, evidence: GrowthEvidence, entity: GrowthEntity, slot: number): LabPlan {
    if (entity.level !== "ad" || !entity.creative || !Number.isInteger(slot) || slot < 0 || slot > 2 ||
        entity.month.purchases < 5 || entity.month.cpa === null || entity.month.cpa <= 0)
        throw new Error("Choose an ad with a creative and at least five reported purchases.");
    const note = `${entity.name} | source ${evidence.account} | ad ${entity.id} | creative ${entity.creative.id}`.slice(0, 300);
    return independentLabPlan({ ...plan, creatives: plan.creatives.map((value, index) => index === slot ? note : value),
        reference: { cpa: entity.month.cpa, source: `${entity.name} (account ${evidence.account}, ad ${entity.id})`.slice(0, 300),
            period: evidence.windows.month, attribution: evidence.attribution } });
}
