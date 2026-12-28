import { type AdsLedger } from "@/ads/ledger";
import type { CompleteCampaign,CreationStep,StepRequest } from "./complete-campaign";
export async function prepareCompleteLedger(db: AdsLedger) {
    await db.assertSchema();
}
export async function assertNoIncompleteExpansion(db: AdsLedger, account: string, except = "") {
    const audienceTable = (await db.prepare("SELECT table_name AS name FROM information_schema.tables WHERE table_schema='ads_control' AND table_name='audience_test_jobs'").get());
    if (audienceTable && (await db.prepare("SELECT id FROM audience_test_jobs WHERE account=$1 AND id<>$2\n    AND state NOT IN ('reviewed','paused') LIMIT 1").get(account, except))) {
        throw new Error("An audience test in this account is incomplete. Inspect its ledger before another creation or activation.");
    }
    const table = (await db.prepare("SELECT table_name AS name FROM information_schema.tables WHERE table_schema='ads_control' AND table_name='post_expansions'").get());
    if (table && (await db.prepare("SELECT e.id FROM post_expansions e JOIN post_launch_jobs p ON p.id=e.parent\n    WHERE p.account=$1 AND e.id<>$2 AND e.state NOT IN ('reviewed','paused','active') LIMIT 1").get(account, except))) {
        throw new Error("An existing-post expansion in this account is incomplete. Inspect its ledger before another creation or activation.");
    }
}
export async function recordCompleteJob(db: AdsLedger, plan: CompleteCampaign, now: string) {
    return await db.transaction(async () => {
        (await assertNoIncompleteExpansion(db, plan.account));
        const postLaunchTable = (await db.prepare("SELECT table_name AS name FROM information_schema.tables WHERE table_schema='ads_control' AND table_name='post_launch_jobs'").get());
        if (postLaunchTable && (await db.prepare("SELECT id FROM post_launch_jobs WHERE account=$1 AND state NOT IN ('reviewed','paused','active') LIMIT 1").get(plan.account))) {
            throw new Error("An existing-post launch in this account is incomplete. Inspect its ledger before starting another creation.");
        }
        const incomplete = (await db.prepare("SELECT id FROM complete_campaign_jobs j WHERE account=$1\n      AND NOT EXISTS (SELECT 1 FROM complete_campaign_resolutions r WHERE r.job_id=j.id AND r.resolution='cancelled_before_submission') AND\n      (SELECT COUNT(*) FROM complete_campaign_steps s WHERE s.job_id=j.id AND s.status='confirmed'\n        AND s.step IN ('campaign','adset','ad')) < 3 LIMIT 1").get(plan.account));
        if (incomplete)
            throw new Error("An earlier full-creation request in this account is incomplete. Check Ads Manager and the shared approval ledger before starting another.");
        const inserted = (await db.prepare("INSERT INTO complete_campaign_jobs (id,account,plan,created_at) VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING")
            .run(plan.requestId, plan.account, JSON.stringify(plan), now)).changes === 1;
        return inserted;
    });
}
export async function recordPendingStep(db: AdsLedger, jobId: string, step: CreationStep, request: StepRequest) {
    const previous = step === "adset" ? "campaign" : step === "ad" ? "adset" : null;
    if (previous) {
        const row = (await db.prepare("SELECT object_id FROM complete_campaign_steps WHERE job_id=$1 AND step=$2 AND status='confirmed'").get(jobId, previous));
        const required = step === "adset" ? request.body.campaign_id : request.body.adset_id;
        if (!row || row.object_id !== required)
            throw new Error("The preceding object has not been confirmed in the ledger.");
    }
    return (await db.prepare("INSERT INTO complete_campaign_steps (job_id,step,request,status)\n    SELECT $1,$2,$3,'pending' WHERE EXISTS (SELECT 1 FROM complete_campaign_jobs WHERE id=$4)\n    AND NOT EXISTS (SELECT 1 FROM complete_campaign_resolutions WHERE job_id=$5) ON CONFLICT DO NOTHING")
        .run(jobId, step, JSON.stringify(request), jobId, jobId)).changes === 1;
}
export async function beginInitialAttempt(db: AdsLedger, jobId: string, step: CreationStep, request: StepRequest) {
    await db.transaction(async () => {
        if (!(await recordPendingStep(db, jobId, step, request)))
            throw new Error("The creation step was already recorded or cancelled.");
        (await db.prepare("INSERT INTO complete_campaign_attempts (job_id,step,state) VALUES ($1,$2,'sending')").run(jobId, step));
    });
}
export async function settleAttempt(db: AdsLedger, jobId: string, step: CreationStep, now: string) {
    const result = (await db.prepare("UPDATE complete_campaign_attempts SET state='settled',settled_at=$1 WHERE job_id=$2 AND step=$3 AND state='sending'").run(now, jobId, step));
    if (result.changes !== 1)
        throw new Error("Could not settle the creation attempt in the ledger.");
}
export async function claimRetry(db: AdsLedger, jobId: string, step: CreationStep, expectedRequest: string, now: number) {
    return await db.transaction(async () => {
        const row = (await db.prepare("SELECT j.account,j.created_at,s.request,s.status,s.object_id,a.state,a.settled_at\n      FROM complete_campaign_jobs j JOIN complete_campaign_steps s ON s.job_id=j.id\n      JOIN complete_campaign_attempts a ON a.job_id=s.job_id AND a.step=s.step\n      WHERE j.id=$1 AND s.step=$2").get(jobId, step));
        if (!row || row.status !== "pending" || row.object_id !== null || row.state !== "settled" ||
            typeof row.account !== "string" || typeof row.created_at !== "string" || typeof row.settled_at !== "string" ||
            typeof row.request !== "string" || row.request !== expectedRequest) {
            throw new Error("This step is no longer eligible for retry. Refresh and inspect the ledger.");
        }
        const created = Date.parse(row.created_at), settled = Date.parse(row.settled_at);
        if (!Number.isFinite(created) || !Number.isFinite(settled) || created > settled || settled > now ||
            now - settled < 120000 || now - created >= 6 * 86400000) {
            throw new Error("Retry requires at least two minutes after the last attempt and must be within six days of the original request.");
        }
        const request = JSON.parse(row.request) as unknown;
        if (!request || typeof request !== "object" || Array.isArray(request))
            throw new Error("Invalid stored request.");
        const value = request as Record<string, unknown>, body = value.body;
        const edge = step === "campaign" ? "campaigns" : step === "adset" ? "adsets" : "ads";
        if (value.edge !== edge || value.key !== `${jobId}-${step}` ||
            !body || typeof body !== "object" || Array.isArray(body) ||
            Object.values(body).some(v => typeof v !== "string") || (body as Record<string, unknown>).status !== "PAUSED") {
            throw new Error("The stored paused request is invalid.");
        }
        let parentId: string | undefined, campaignId: string | undefined;
        if (step !== "campaign") {
            const parent = (await db.prepare("SELECT object_id FROM complete_campaign_steps WHERE job_id=$1 AND step='campaign' AND status='confirmed'").get(jobId));
            if (!parent || typeof parent.object_id !== "string" || !/^\d+$/.test(parent.object_id))
                throw new Error("The stored campaign parent is not confirmed.");
            campaignId = parent.object_id;
            if (step === "adset") {
                if ((body as Record<string, unknown>).campaign_id !== campaignId)
                    throw new Error("The stored campaign parent is not confirmed.");
                parentId = campaignId;
            }
            else {
                const adset = (await db.prepare("SELECT object_id FROM complete_campaign_steps WHERE job_id=$1 AND step='adset' AND status='confirmed'").get(jobId));
                if (!adset || typeof adset.object_id !== "string" || !/^\d+$/.test(adset.object_id) ||
                    (body as Record<string, unknown>).adset_id !== adset.object_id)
                    throw new Error("The stored ad-set parent is not confirmed.");
                parentId = adset.object_id;
            }
        }
        const claimed = (await db.prepare("UPDATE complete_campaign_attempts SET state='sending' WHERE job_id=$1 AND step=$2 AND state='settled'").run(jobId, step));
        if (claimed.changes !== 1)
            throw new Error("Another attempt is already in progress.");
        return { account: row.account, request: { edge, key: value.key, body: body as Record<string, string> }, parentId, campaignId };
    });
}
export async function cancelUnsubmittedJob(db: AdsLedger, jobId: string, now: string) {
    await db.transaction(async () => {
        const result = (await db.prepare("INSERT INTO complete_campaign_resolutions (job_id,resolution,resolved_at)\n      SELECT id,'cancelled_before_submission',$1 FROM complete_campaign_jobs j WHERE j.id=$2\n      AND NOT EXISTS (SELECT 1 FROM complete_campaign_steps s WHERE s.job_id=j.id) ON CONFLICT DO NOTHING").run(now, jobId));
        if (result.changes !== 1)
            throw new Error("This job cannot be cancelled: it is already resolved, has a recorded step, or does not exist.");
    });
}
export async function confirmCompleteStep(db: AdsLedger, jobId: string, step: CreationStep, id: string) {
    if (!/^\d+$/.test(id))
        throw new Error("Invalid Meta object ID.");
    const result = (await db.prepare("UPDATE complete_campaign_steps SET status='confirmed' WHERE job_id=$1 AND step=$2 AND status='pending' AND object_id=$3").run(jobId, step, id));
    if (result.changes !== 1)
        throw new Error("The creation ledger could not confirm the step.");
}
export async function recordReturnedId(db: AdsLedger, jobId: string, step: CreationStep, id: string) {
    if (!/^\d+$/.test(id))
        throw new Error("Invalid Meta object ID.");
    const result = (await db.prepare("UPDATE complete_campaign_steps SET object_id=$1 WHERE job_id=$2 AND step=$3 AND status='pending' AND object_id IS NULL").run(id, jobId, step));
    if (result.changes !== 1)
        throw new Error("The creation ledger could not record the returned ID.");
}
export async function listCompleteJobs(db: AdsLedger) {
    const jobs = (await db.prepare("SELECT id,account,plan,created_at FROM complete_campaign_jobs ORDER BY created_at DESC LIMIT 20").all());
    return (await Promise.all(jobs.map(async (job) => {
        if (typeof job.id !== "string" || typeof job.account !== "string" || typeof job.plan !== "string" || typeof job.created_at !== "string")
            throw new Error("The creation ledger contains an invalid job.");
        const steps = (await db.prepare("SELECT step,status,object_id,request FROM complete_campaign_steps WHERE job_id=$1 ORDER BY ledger_sequence").all(job.id));
        const resolutionTable = (await db.prepare("SELECT table_name AS name FROM information_schema.tables WHERE table_schema='ads_control' AND table_name='complete_campaign_resolutions'").get());
        const resolution = resolutionTable ? (await db.prepare("SELECT resolution,resolved_at FROM complete_campaign_resolutions WHERE job_id=$1").get(job.id)) : undefined;
        return { id: job.id, account: job.account, plan: job.plan, createdAt: job.created_at, steps, resolution };
    })));
}
export async function getPendingVerification(db: AdsLedger, jobId: string, step: CreationStep) {
    const row = (await db.prepare("SELECT j.account,s.object_id FROM complete_campaign_jobs j JOIN complete_campaign_steps s ON s.job_id=j.id\n    WHERE j.id=$1 AND s.step=$2 AND s.status='pending'").get(jobId, step));
    if (!row || typeof row.account !== "string" || typeof row.object_id !== "string" || !/^\d+$/.test(row.object_id)) {
        throw new Error("No pending step with a recorded Meta ID is available for verification.");
    }
    const previous = step === "adset" ? "campaign" : step === "ad" ? "adset" : null;
    let parentId: string | undefined;
    if (previous) {
        const parent = (await db.prepare("SELECT object_id FROM complete_campaign_steps WHERE job_id=$1 AND step=$2 AND status='confirmed'").get(jobId, previous));
        if (!parent || typeof parent.object_id !== "string" || !/^\d+$/.test(parent.object_id))
            throw new Error("The parent step is not confirmed in the ledger.");
        parentId = parent.object_id;
    }
    return { account: row.account, id: row.object_id, parentId };
}
