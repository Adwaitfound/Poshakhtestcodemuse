import { creationAccounts,type CreationConfig } from "./campaign-create";
import { providerJson,record,text } from "./reporting";
export type PauseSnapshot = {
    account: string;
    id: string;
    name: string;
    status: string;
    effectiveStatus: string;
};
export function validatePauseTarget(account: string, id: string) {
    if (!creationAccounts.some(value => value === account))
        throw new Error("Campaign management is restricted to accounts 9868 and 2764.");
    if (!/^\d{1,30}$/.test(id))
        throw new Error("Invalid campaign ID.");
}
export async function fetchPauseSnapshot(config: CreationConfig, account: string, id: string, fetcher: typeof fetch = fetch): Promise<PauseSnapshot> {
    validatePauseTarget(account, id);
    const response = await fetcher(`https://graph.facebook.com/${config.version}/${id}?fields=id,account_id,name,status,effective_status`, {
        headers: { Authorization: `Bearer ${config.token}` }, cache: "no-store", redirect: "error", signal: AbortSignal.timeout(20000)
    });
    const row = record(await providerJson(response, "Meta campaign"));
    if (text(row.id) !== id || text(row.account_id) !== account)
        throw new Error("Meta did not confirm the requested campaign belongs to this account.");
    return { id, account, name: text(row.name), status: text(row.status), effectiveStatus: text(row.effective_status) };
}
export function verifyPauseReview(snapshot: PauseSnapshot, reviewedName: string) {
    if (snapshot.name !== reviewedName)
        throw new Error("The campaign name changed since review. Refresh and review it again.");
    if (snapshot.status !== "ACTIVE" || snapshot.effectiveStatus !== "ACTIVE")
        throw new Error("The campaign is no longer active. Refresh and review its current status.");
}
export async function sendPause(config: CreationConfig, snapshot: PauseSnapshot, fetcher: typeof fetch = fetch) {
    validatePauseTarget(snapshot.account, snapshot.id);
    const response = await fetcher(`https://graph.facebook.com/${config.version}/${snapshot.id}`, {
        method: "POST", headers: { Authorization: `Bearer ${config.token}`, "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ status: "PAUSED" }), cache: "no-store", redirect: "error", signal: AbortSignal.timeout(20000)
    });
    const payload = record(await providerJson(response, "Meta campaign update"));
    if (payload.success !== true)
        throw new Error("Meta did not confirm the update.");
}
