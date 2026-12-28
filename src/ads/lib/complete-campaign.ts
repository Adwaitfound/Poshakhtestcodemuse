import { rupeesToPaise } from "./campaign-budget";
import { creationAccounts,validateCreation } from "./campaign-create";
import { fetchMetaRows } from "./meta";
import { record,text } from "./reporting";
export type CompleteCampaign = {
    requestId: string;
    account: string;
    campaign: string;
    adset: string;
    ad: string;
    budget: string;
    start: string;
    end: string;
    pixelId: string;
    creativeId: string;
    conversionDomain: string;
    audience: "manual" | "advantage";
    country: string;
    minAge: number;
    maxAge: number;
    gender: "all" | "women" | "men";
};
export type CreationStep = "campaign" | "adset" | "ad";
export type StepRequest = {
    edge: string;
    key: string;
    body: Record<string, string>;
};
export async function creationResponseError(response: Response): Promise<Error> {
    let detail = "";
    try {
        const body = record(await response.json()), error = record(body.error);
        const code = error.code, subcode = error.error_subcode;
        if (typeof code === "number" && Number.isSafeInteger(code) && code >= 0) {
            detail = `, Meta code ${code}`;
            if (typeof subcode === "number" && Number.isSafeInteger(subcode) && subcode >= 0)
                detail += ` / ${subcode}`;
        }
    }
    catch (issue) {
        console.error("Could not parse Meta creation error", { type: issue instanceof Error ? issue.name : "Unknown" });
    }
    return new Error(`Meta returned HTTP ${response.status}${detail}; the outcome may be uncertain. Inspect the ledger and Ads Manager before retrying.`);
}
function name(value: string, label: string) {
    const trimmed = value.trim();
    if (!trimmed || trimmed.length > 200 || /[\u0000-\u001f\u007f]/.test(trimmed))
        throw new Error(`Enter a valid ${label} name of up to 200 characters.`);
    return trimmed;
}
export function validateCompleteCampaign(input: CompleteCampaign, now = Date.now()): CompleteCampaign {
    const campaign = validateCreation({ requestId: input.requestId, account: input.account, name: input.campaign });
    const adset = name(input.adset, "ad set"), ad = name(input.ad, "ad");
    rupeesToPaise(input.budget);
    for (const [label, value] of [["pixel", input.pixelId], ["creative", input.creativeId]] as const) {
        if (!/^\d{1,30}$/.test(value))
            throw new Error(`Enter a valid ${label} ID.`);
    }
    if (!/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/.test(input.conversionDomain) || input.conversionDomain.length > 253) {
        throw new Error("Enter a valid lower-case conversion domain without a URL or path.");
    }
    if (!["manual", "advantage"].includes(input.audience) || !["all", "women", "men"].includes(input.gender))
        throw new Error("Choose a valid audience and gender.");
    if (input.country !== "IN")
        throw new Error("This workflow currently supports India only.");
    if (!Number.isInteger(input.minAge) || !Number.isInteger(input.maxAge) || input.minAge < 18 || input.maxAge > 65 || input.minAge > input.maxAge)
        throw new Error("Enter a valid age range between 18 and 65.");
    const datePattern = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:00\+05:30$/;
    const start = Date.parse(input.start), end = Date.parse(input.end);
    if (!datePattern.test(input.start) || !datePattern.test(input.end) || !Number.isFinite(start) || !Number.isFinite(end) ||
        new Date(start + 19800000).toISOString().slice(0, 19) !== input.start.slice(0, 19) ||
        new Date(end + 19800000).toISOString().slice(0, 19) !== input.end.slice(0, 19) || start <= now || end <= start) {
        throw new Error("Choose valid future start and end times in India time, with the end after the start.");
    }
    return { ...input, campaign: campaign.name, adset, ad };
}
export function completeStepRequest(input: CompleteCampaign, step: CreationStep, ids: {
    campaign?: string;
    adset?: string;
}): StepRequest {
    const base = input.requestId;
    if (step === "campaign")
        return { edge: "campaigns", key: `${base}-campaign`, body: {
                name: input.campaign, objective: "OUTCOME_SALES", status: "PAUSED", buying_type: "AUCTION", special_ad_categories: "[]"
            } };
    if (!ids.campaign || !/^\d+$/.test(ids.campaign))
        throw new Error("A confirmed campaign ID is required before creating an ad set.");
    if (step === "adset") {
        const targeting = {
            geo_locations: { countries: [input.country] }, age_min: input.minAge, age_max: input.maxAge,
            ...(input.gender === "all" ? {} : { genders: [input.gender === "men" ? 1 : 2] }),
            targeting_automation: { advantage_audience: input.audience === "advantage" ? 1 : 0 }
        };
        return { edge: "adsets", key: `${base}-adset`, body: {
                name: input.adset, campaign_id: ids.campaign, status: "PAUSED", daily_budget: rupeesToPaise(input.budget),
                start_time: input.start, end_time: input.end, billing_event: "IMPRESSIONS", optimization_goal: "OFFSITE_CONVERSIONS",
                promoted_object: JSON.stringify({ pixel_id: input.pixelId, custom_event_type: "PURCHASE" }), targeting: JSON.stringify(targeting)
            } };
    }
    if (!ids.adset || !/^\d+$/.test(ids.adset))
        throw new Error("A confirmed ad-set ID is required before creating an ad.");
    return { edge: "ads", key: `${base}-ad`, body: {
            name: input.ad, adset_id: ids.adset, status: "PAUSED", creative: JSON.stringify({ creative_id: input.creativeId }),
            conversion_domain: input.conversionDomain
        } };
}
export async function sendCompleteStep(config: {
    token: string;
    version: string;
}, account: string, request: StepRequest, fetcher: typeof fetch = fetch) {
    if (!creationAccounts.some(id => id === account) || !["campaigns", "adsets", "ads"].includes(request.edge) ||
        request.body.status !== "PAUSED" || !/^[a-zA-Z0-9_-]{1,128}$/.test(request.key))
        throw new Error("Invalid paused creation request.");
    const response = await fetcher(`https://graph.facebook.com/${config.version}/act_${account}/${request.edge}`, {
        method: "POST", headers: { Authorization: `Bearer ${config.token}`, "Content-Type": "application/x-www-form-urlencoded", "X-Client-Idempotent-Key": request.key },
        body: new URLSearchParams(request.body), cache: "no-store", redirect: "error", signal: AbortSignal.timeout(20000)
    });
    if (!response.ok)
        throw await creationResponseError(response);
    const id = text(record(await response.json()).id);
    if (!/^\d+$/.test(id))
        throw new Error("Meta did not return a valid object ID; the outcome may be uncertain.");
    return id;
}
export async function checkCompleteAssets(config: {
    token: string;
    version: string;
}, input: CompleteCampaign, fetcher: typeof fetch = fetch) {
    const options = { headers: { Authorization: `Bearer ${config.token}` }, cache: "no-store" as const, redirect: "error" as const, signal: AbortSignal.timeout(20000) };
    const [accountResponse, creativeResponse, pixels] = await Promise.all([
        fetcher(`https://graph.facebook.com/${config.version}/act_${input.account}?fields=id,currency,timezone_name,account_status`, options),
        fetcher(`https://graph.facebook.com/${config.version}/${input.creativeId}?fields=id,account_id`, options),
        fetchMetaRows({ ...config, ids: [input.account] }, input.account, "adspixels", { fields: "id,name" }, fetcher)
    ]);
    if (!accountResponse.ok || !creativeResponse.ok)
        throw new Error("Meta could not verify the account or creative. Check creation access.");
    const account = record(await accountResponse.json()), creative = record(await creativeResponse.json());
    if (text(account.id) !== `act_${input.account}` || text(account.currency) !== "INR" ||
        text(account.timezone_name) !== "Asia/Kolkata" || Number(account.account_status) !== 1)
        throw new Error("Meta did not confirm an active INR account in India time.");
    if (text(creative.id) !== input.creativeId || text(creative.account_id) !== input.account)
        throw new Error("Meta did not confirm that the creative belongs to this account.");
    if (!pixels.some(pixel => text(record(pixel).id) === input.pixelId))
        throw new Error("The pixel was not returned for this account.");
}
export async function verifyCreatedStep(config: {
    token: string;
    version: string;
}, account: string, step: CreationStep, id: string, parentId: string | undefined, fetcher: typeof fetch = fetch) {
    if (!/^\d+$/.test(id))
        throw new Error("Invalid created object ID.");
    const parentField = step === "adset" ? "campaign_id" : step === "ad" ? "adset_id" : null;
    const fields = `id,account_id,status${parentField ? `,${parentField}` : ""}`;
    const response = await fetcher(`https://graph.facebook.com/${config.version}/${id}?fields=${fields}`, {
        headers: { Authorization: `Bearer ${config.token}` }, cache: "no-store", redirect: "error", signal: AbortSignal.timeout(20000)
    });
    if (!response.ok)
        throw new Error("Meta could not verify the created object.");
    const row = record(await response.json());
    if (text(row.id) !== id || text(row.account_id) !== account || text(row.status) !== "PAUSED" ||
        (parentField !== null && (!parentId || text(row[parentField]) !== parentId)))
        throw new Error("Meta did not confirm the paused object and its parent.");
}
