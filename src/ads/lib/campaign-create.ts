import { list,record,text } from "./reporting";
export const creationAccounts = ["3802939053359868", "1556543769812764"] as const;
export type CreationRequest = {
    account: string;
    name: string;
    requestId: string;
};
export type CreationConfig = {
    token: string;
    version: string;
};
export function creationToken(env: Record<string, string | undefined>): string | null {
    const separate = env.META_CREATION_ACCESS_TOKEN?.trim();
    if (separate)
        return separate;
    return env.ADS_CREATION_USE_REPORTING_TOKEN === "true" ? env.META_ACCESS_TOKEN?.trim() || null : null;
}
export function validateCreation(input: CreationRequest): CreationRequest {
    if (!creationAccounts.some(id => id === input.account))
        throw new Error("Campaign creation is restricted to accounts 9868 and 2764.");
    const name = input.name.trim();
    if (name.length < 1 || name.length > 200 || /[\u0000-\u001f\u007f]/.test(name))
        throw new Error("Enter a campaign name between 1 and 200 characters without control characters.");
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(input.requestId))
        throw new Error("Invalid creation request. Start a new review.");
    return { account: input.account, name, requestId: input.requestId };
}
export async function checkCreationAccess(config: CreationConfig, account: string, fetcher: typeof fetch = fetch) {
    const headers = { Authorization: `Bearer ${config.token}` };
    const options = { headers, cache: "no-store" as const, redirect: "error" as const, signal: AbortSignal.timeout(20000) };
    const [permissions, metadata] = await Promise.all([
        fetcher(`https://graph.facebook.com/${config.version}/me/permissions`, options),
        fetcher(`https://graph.facebook.com/${config.version}/act_${account}?fields=id,account_status`, options)
    ]);
    if (!permissions.ok || !metadata.ok)
        throw new Error("Meta could not verify write permission and account access. Check the separate creation connection.");
    const granted = list(record(await permissions.json()).data).map(record)
        .filter(item => item.status === "granted").map(item => item.permission);
    if (!granted.includes("ads_management"))
        throw new Error("The separate Meta creation token does not have ads_management permission.");
    const returned = record(await metadata.json());
    if (text(returned.id) !== `act_${account}` || Number(returned.account_status) !== 1)
        throw new Error("Meta did not confirm an active matching ad account for the creation token.");
}
export async function sendPausedCampaign(config: CreationConfig, request: CreationRequest, fetcher: typeof fetch = fetch): Promise<string> {
    request = validateCreation(request);
    const body = new URLSearchParams({
        name: request.name, objective: "OUTCOME_SALES", status: "PAUSED",
        buying_type: "AUCTION", special_ad_categories: "[]"
    });
    const response = await fetcher(`https://graph.facebook.com/${config.version}/act_${request.account}/campaigns`, {
        method: "POST", headers: { Authorization: `Bearer ${config.token}`, "Content-Type": "application/x-www-form-urlencoded",
            "X-Client-Idempotent-Key": request.requestId }, body,
        cache: "no-store", redirect: "error", signal: AbortSignal.timeout(20000)
    });
    if (!response.ok)
        throw new Error(`Meta returned HTTP ${response.status}. The outcome may be uncertain; check Ads Manager before attempting another creation.`);
    const id = text(record(await response.json()).id);
    if (!/^\d+$/.test(id))
        throw new Error("Meta did not return a valid campaign ID. Check Ads Manager before attempting another creation.");
    return id;
}
