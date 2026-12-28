import { type CreationConfig } from "./campaign-create";
import { validatePauseTarget } from "./campaign-pause";
import { providerJson,record,text } from "./reporting";
export type BudgetSnapshot = {
    account: string;
    id: string;
    name: string;
    status: string;
    dailyBudget: string | null;
};
export function rupeesToPaise(value: string): string {
    if (!/^\d{1,8}(?:\.\d{1,2})?$/.test(value))
        throw new Error("Enter a daily budget in INR with at most two decimal places.");
    const [whole = "", fraction = ""] = value.split(".");
    const paise = BigInt(whole) * 100n + BigInt(fraction.padEnd(2, "0"));
    if (paise <= 0n)
        throw new Error("The daily budget must be positive.");
    return paise.toString();
}
export function formatPaise(value: string): string {
    if (!/^\d{1,11}$/.test(value))
        throw new Error("Meta returned an invalid daily budget.");
    const amount = BigInt(value);
    return `${amount / 100n}.${(amount % 100n).toString().padStart(2, "0")}`;
}
export async function fetchBudgetSnapshot(config: CreationConfig, account: string, id: string, fetcher: typeof fetch = fetch): Promise<BudgetSnapshot> {
    validatePauseTarget(account, id);
    const options = { headers: { Authorization: `Bearer ${config.token}` }, cache: "no-store" as const, redirect: "error" as const, signal: AbortSignal.timeout(20000) };
    const [campaign, metadata] = await Promise.all([
        fetcher(`https://graph.facebook.com/${config.version}/${id}?fields=id,account_id,name,status,daily_budget,lifetime_budget`, options).then(r => providerJson(r, "Meta campaign")),
        fetcher(`https://graph.facebook.com/${config.version}/act_${account}?fields=id,currency`, options).then(r => providerJson(r, "Meta account"))
    ]);
    const row = record(campaign), acct = record(metadata);
    if (text(row.id) !== id || text(row.account_id) !== account || text(acct.id) !== `act_${account}`)
        throw new Error("Meta did not confirm campaign ownership.");
    if (text(acct.currency) !== "INR")
        throw new Error("Budget editing currently supports INR accounts only.");
    const dailyBudget = row.daily_budget === undefined || row.daily_budget === null ? null : text(row.daily_budget);
    if (dailyBudget !== null)
        formatPaise(dailyBudget);
    if (row.lifetime_budget !== undefined && row.lifetime_budget !== null && String(row.lifetime_budget) !== "0")
        throw new Error("This campaign has a lifetime budget; daily budget editing is unavailable.");
    return { account, id, name: text(row.name), status: text(row.status), dailyBudget };
}
export function verifyBudgetReview(snapshot: BudgetSnapshot, reviewed: BudgetSnapshot, nextPaise: string) {
    if (snapshot.account !== reviewed.account || snapshot.id !== reviewed.id || snapshot.name !== reviewed.name ||
        snapshot.status !== reviewed.status || snapshot.dailyBudget !== reviewed.dailyBudget)
        throw new Error("Campaign details or budget changed since review. Refresh and review again.");
    if (snapshot.dailyBudget === null)
        throw new Error("This campaign does not have a campaign-level daily budget. Ad-set budget editing is not available here.");
    if (!["ACTIVE", "PAUSED"].includes(snapshot.status))
        throw new Error("Only active or paused campaigns can be edited here.");
    if (snapshot.dailyBudget === nextPaise)
        throw new Error("The new budget is the same as the current budget.");
}
export async function sendBudget(config: CreationConfig, snapshot: BudgetSnapshot, nextPaise: string, fetcher: typeof fetch = fetch) {
    validatePauseTarget(snapshot.account, snapshot.id);
    formatPaise(nextPaise);
    if (BigInt(nextPaise) <= 0n)
        throw new Error("Budget must be positive.");
    const response = await fetcher(`https://graph.facebook.com/${config.version}/${snapshot.id}`, {
        method: "POST", headers: { Authorization: `Bearer ${config.token}`, "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ daily_budget: nextPaise }), cache: "no-store", redirect: "error", signal: AbortSignal.timeout(20000)
    });
    if (record(await providerJson(response, "Meta campaign budget update")).success !== true)
        throw new Error("Meta did not confirm the budget update.");
}
