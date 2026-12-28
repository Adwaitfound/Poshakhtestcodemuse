import { type AdsLedger } from "@/ads/ledger";
export async function preparePauseLedger(db: AdsLedger) {
    await db.assertSchema();
}
export async function recordPauseRequest(db: AdsLedger, request: {
    id: string;
    account: string;
    campaignId: string;
    name: string;
}, now: string) {
    return (await db.prepare("INSERT INTO campaign_pause_requests (id,account,campaign_id,name,status,created_at) VALUES ($1,$2,$3,$4,'pending',$5) ON CONFLICT DO NOTHING")
        .run(request.id, request.account, request.campaignId, request.name, now)).changes === 1;
}
export async function recordVerifiedPause(db: AdsLedger, id: string) {
    const result = (await db.prepare("UPDATE campaign_pause_requests SET status='verified_paused' WHERE id=$1 AND status='pending'").run(id));
    if (result.changes !== 1)
        throw new Error("The pause ledger could not confirm the request.");
}
