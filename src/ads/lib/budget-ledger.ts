import { type AdsLedger } from "@/ads/ledger";
import type { BudgetSnapshot } from "./campaign-budget";
export async function prepareBudgetLedger(db: AdsLedger) {
    await db.assertSchema();
}
export async function recordBudgetRequest(db: AdsLedger, id: string, snapshot: BudgetSnapshot, next: string, now: string) {
    if (snapshot.dailyBudget === null)
        throw new Error("Cannot record a missing campaign budget.");
    return (await db.prepare("INSERT INTO campaign_budget_requests (id,account,campaign_id,name,campaign_status,old_budget,new_budget,status,created_at) VALUES ($1,$2,$3,$4,$5,$6,$7,'pending',$8) ON CONFLICT DO NOTHING")
        .run(id, snapshot.account, snapshot.id, snapshot.name, snapshot.status, snapshot.dailyBudget, next, now)).changes === 1;
}
export async function recordVerifiedBudget(db: AdsLedger, id: string) {
    if ((await db.prepare("UPDATE campaign_budget_requests SET status='verified' WHERE id=$1 AND status='pending'").run(id)).changes !== 1)
        throw new Error("Budget ledger update failed.");
}
