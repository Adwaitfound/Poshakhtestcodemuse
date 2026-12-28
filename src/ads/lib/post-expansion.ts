import { type AdsLedger } from "@/ads/ledger";
import { randomUUID } from "node:crypto";
import { checkCreationAccess,type CreationConfig } from "./campaign-create";
import { completeStepRequest,creationResponseError,sendCompleteStep,validateCompleteCampaign } from "./complete-campaign";
import { assertNoIncompleteExpansion } from "./complete-ledger";
import { fetchCreativeReview } from "./creative-review";
import { fetchExistingPagePost } from "./existing-page-post";
import { digest,launchSnapshot,loadPostJob,postLaunchTarget,reviewPostLaunch,sourcePostFingerprint,verifyImported,verifyLaunchObject,verifyPostSource,type LaunchIds,type PostReview } from "./post-launch";
import { providerJson,record,text } from "./reporting";
type ExpansionReview = {
    id: string;
    parent: string;
    createdAt: string;
    anchorHash: string;
    candidates: PostReview[];
};
export type Expansion = {
    review: ExpansionReview;
    state: string;
    problem: string | null;
    ids: LaunchIds[];
    blocked: boolean;
};
export async function prepareExpansionLedger(db: AdsLedger) {
    await db.assertSchema();
}
export async function loadExpansion(db: AdsLedger, id: string): Promise<Expansion> {
    const row = (await db.prepare("SELECT review,state,problem FROM post_expansions WHERE id=$1").get(id));
    if (!row || typeof row.review !== "string" || typeof row.state !== "string")
        throw new Error("Expansion review was not found.");
    const review: ExpansionReview = JSON.parse(row.review);
    const ids: LaunchIds[] = [{}, {}];
    let blocked = false;
    for (const step of (await db.prepare("SELECT slot,step,state,object_id FROM post_expansion_steps WHERE job_id=$1").all(id))) {
        const slotIds = typeof step.slot === "number" ? ids[step.slot] : undefined;
        if (!slotIds)
            throw new Error("Invalid expansion ledger slot.");
        if (step.step !== "creative" && step.step !== "ad" && step.step !== "activate")
            throw new Error("Invalid expansion ledger step.");
        if (step.step !== "activate" && typeof step.object_id === "string")
            slotIds[step.step] = step.object_id;
        if (step.state === "sending")
            blocked = true;
    }
    return { review, ids, blocked, state: row.state, problem: typeof row.problem === "string" ? row.problem : null };
}
async function parentJob(db: AdsLedger, parent: string) {
    const job = (await loadPostJob(db, parent));
    if (job.state !== "active")
        throw new Error("Expansion requires the verified active original launch.");
    const plan = job.activationPlan ?? job.review.plan;
    validateCompleteCampaign(plan);
    return { ...job, review: { ...job.review, plan } };
}
async function assertAccountIdle(db: AdsLedger, id: string) {
    (await assertNoIncompleteExpansion(db, postLaunchTarget, id));
    if ((await db.prepare("SELECT id FROM post_launch_jobs WHERE account=$1 AND state NOT IN ('reviewed','paused','active') LIMIT 1").get(postLaunchTarget))) {
        throw new Error("Another original launch is incomplete. Inspect its ledger before expansion.");
    }
    const completeTable = (await db.prepare("SELECT table_name AS name FROM information_schema.tables WHERE table_schema='ads_control' AND table_name='complete_campaign_jobs'").get());
    if (completeTable && (await db.prepare("SELECT id FROM complete_campaign_jobs j WHERE account=$1\n    AND NOT EXISTS (SELECT 1 FROM complete_campaign_resolutions r WHERE r.job_id=j.id)\n    AND (SELECT COUNT(*) FROM complete_campaign_steps s WHERE s.job_id=j.id AND s.status='confirmed')<3 LIMIT 1").get(postLaunchTarget))) {
        throw new Error("Another full campaign creation is incomplete. Inspect its ledger before expansion.");
    }
}
export async function prepareExpansion(db: AdsLedger, config: CreationConfig, parent: string, sources: {
    account: string;
    ad: string;
}[], fetcher: typeof fetch = fetch) {
    if (sources.length !== 2 || new Set(sources.map(source => `${source.account}:${source.ad}`)).size !== 2) {
        throw new Error("Choose exactly two different source ads.");
    }
    const job = (await parentJob(db, parent));
    const previous = (await db.prepare("SELECT id,state FROM post_expansions WHERE parent=$1").get(parent));
    if (previous && previous.state !== "reviewed")
        throw new Error("This launch already has an expansion. Load its ledger; do not create another.");
    const anchor = await launchSnapshot(config, job.review, job.ids, { campaign: "ACTIVE", adset: "ACTIVE", ad: "ACTIVE" }, fetcher);
    const candidates: PostReview[] = [];
    for (const source of sources) {
        const candidate = await reviewPostLaunch(config, source.account, source.ad, job.review.plan.budget, fetcher);
        if (candidate.post === job.review.post || candidates.some(item => item.post === candidate.post) ||
            candidate.page !== job.review.page || candidate.plan.pixelId !== job.review.plan.pixelId ||
            candidate.plan.conversionDomain !== job.review.plan.conversionDomain) {
            throw new Error("Candidates must use distinct posts on the same Page, Purchase pixel and storefront domain.");
        }
        candidates.push({ ...candidate, plan: { ...job.review.plan, requestId: candidate.id,
                ad: candidate.plan.ad, creativeId: candidate.sourceCreative } });
    }
    const review: ExpansionReview = { id: randomUUID(), parent, createdAt: new Date().toISOString(), anchorHash: digest(anchor), candidates };
    await db.transaction(async () => {
        const current = (await db.prepare("SELECT id,state FROM post_expansions WHERE parent=$1").get(parent));
        if (current) {
            if (current.state !== "reviewed" || typeof current.id !== "string")
                throw new Error("The expansion is already claimed.");
            (await db.prepare("DELETE FROM post_expansions WHERE id=$1 AND state='reviewed'").run(current.id));
        }
        (await db.prepare("INSERT INTO post_expansions(id,parent,review,state) VALUES ($1,$2,$3,'reviewed')")
            .run(review.id, parent, JSON.stringify(review)));
    });
    return (await loadExpansion(db, review.id));
}
async function expansionSnapshot(db: AdsLedger, config: CreationConfig, expansion: Expansion, statuses: string[], fetcher: typeof fetch) {
    const job = (await parentJob(db, expansion.review.parent));
    const expectedAds = [job.ids.ad, ...expansion.ids.map(ids => ids.ad)].filter((id): id is string => !!id);
    const anchor = await launchSnapshot(config, job.review, job.ids, { campaign: "ACTIVE", adset: "ACTIVE", ad: "ACTIVE" }, fetcher, expectedAds);
    if (digest(anchor) !== expansion.review.anchorHash)
        throw new Error("Existing campaign settings or content changed. Expansion is blocked.");
    const added: unknown[] = [];
    for (const [slot, candidate] of expansion.review.candidates.entries()) {
        if (digest(await fetchExistingPagePost(config, candidate.post, fetcher)) !== candidate.postFingerprint) {
            throw new Error("A candidate Page post changed since review.");
        }
        const ids = expansion.ids[slot];
        if (!ids)
            throw new Error("Expansion IDs are missing.");
        if (ids.creative)
            await verifyImported(config, candidate, ids.creative, fetcher);
        if (ids.ad) {
            if (!ids.creative)
                throw new Error("The addition has no confirmed creative.");
            const creative = await fetchCreativeReview(config, postLaunchTarget, ids.creative, fetcher);
            const row = await verifyLaunchObject(config, candidate.plan, { ...ids, campaign: job.ids.campaign, adset: job.ids.adset }, "ad", statuses[slot] ?? "PAUSED", fetcher);
            added.push({ object: { ...row, status: "PAUSED" }, creativeFingerprint: sourcePostFingerprint(creative),
                creativeName: creative.name, story: creative.story, variants: creative.assetFeed });
        }
        else
            added.push(null);
    }
    return { anchor, added };
}
async function importCreative(config: CreationConfig, request: {
    key: string;
    body: Record<string, string>;
}, fetcher: typeof fetch) {
    const response = await fetcher(`https://graph.facebook.com/${config.version}/act_${postLaunchTarget}/adcreatives`, {
        method: "POST", headers: { Authorization: `Bearer ${config.token}`, "Content-Type": "application/x-www-form-urlencoded",
            "X-Client-Idempotent-Key": request.key }, body: new URLSearchParams(request.body),
        cache: "no-store", redirect: "error", signal: AbortSignal.timeout(20000)
    });
    if (!response.ok)
        throw await creationResponseError(response);
    const id = text(record(await providerJson(response, "Meta expansion creative")).id);
    if (!/^\d+$/.test(id))
        throw new Error("Meta did not return a creative ID. Do not retry.");
    return id;
}
export async function createExpansion(db: AdsLedger, config: CreationConfig, id: string, fetcher: typeof fetch = fetch) {
    let expansion = (await loadExpansion(db, id));
    if (!["reviewed", "stopped"].includes(expansion.state) || expansion.blocked)
        throw new Error("Expansion is running, complete or has an uncertain write. Do not resend.");
    const parent = (await parentJob(db, expansion.review.parent));
    await checkCreationAccess(config, postLaunchTarget, fetcher);
    for (const candidate of expansion.review.candidates) {
        await verifyPostSource(config, candidate, fetcher);
    }
    await expansionSnapshot(db, config, expansion, ["PAUSED", "PAUSED"], fetcher);
    await db.transaction(async () => {
        (await assertAccountIdle(db, id));
        if ((await db.prepare("UPDATE post_expansions SET state='creating',problem=NULL WHERE id=$1 AND state IN ('reviewed','stopped')").run(id)).changes !== 1) {
            throw new Error("Expansion was already claimed.");
        }
    });
    try {
        for (const [slot, candidate] of expansion.review.candidates.entries()) {
            for (const step of ["creative", "ad"] as const) {
                expansion = (await loadExpansion(db, id));
                await expansionSnapshot(db, config, expansion, ["PAUSED", "PAUSED"], fetcher);
                const ids = expansion.ids[slot];
                if (!ids)
                    throw new Error("Missing expansion slot.");
                const prior = (await db.prepare("SELECT state,object_id FROM post_expansion_steps WHERE job_id=$1 AND slot=$2 AND step=$3").get(id, slot, step));
                if (!prior) {
                    const request = step === "creative" ? { key: `${id}-${slot}-creative`, edge: "adcreatives",
                        body: { name: `${candidate.sourceName} - existing post`, object_story_id: candidate.post } }
                        : completeStepRequest({ ...candidate.plan, requestId: `${id}-${slot}`, creativeId: ids.creative ?? "" }, "ad", parent.ids);
                    (await db.prepare("INSERT INTO post_expansion_steps(job_id,slot,step,request,state) VALUES ($1,$2,$3,$4,'sending')")
                        .run(id, slot, step, JSON.stringify(request)));
                    const objectId = step === "creative" ? await importCreative(config, request, fetcher)
                        : await sendCompleteStep(config, postLaunchTarget, request, fetcher);
                    (await db.prepare("UPDATE post_expansion_steps SET state='returned',object_id=$1 WHERE job_id=$2 AND slot=$3 AND step=$4")
                        .run(objectId, id, slot, step));
                }
                else if (prior.state === "sending" || typeof prior.object_id !== "string")
                    throw new Error("A request has an unknown outcome. No retries are allowed.");
                await expansionSnapshot(db, config, (await loadExpansion(db, id)), ["PAUSED", "PAUSED"], fetcher);
                (await db.prepare("UPDATE post_expansion_steps SET state='confirmed' WHERE job_id=$1 AND slot=$2 AND step=$3").run(id, slot, step));
            }
        }
        (await db.prepare("UPDATE post_expansions SET state='paused',problem=NULL WHERE id=$1").run(id));
    }
    catch (issue) {
        (await db.prepare("UPDATE post_expansions SET state='stopped',problem=$1 WHERE id=$2")
            .run("Expansion stopped. Some objects may exist; unknown outcomes cannot be retried. The original ad and shared budget were not updated.", id));
        throw issue;
    }
    return (await loadExpansion(db, id));
}
export async function reviewExpansionActivation(db: AdsLedger, config: CreationConfig, id: string, fetcher: typeof fetch = fetch) {
    const expansion = (await loadExpansion(db, id));
    if (expansion.state !== "paused" || expansion.ids.some(ids => !ids.creative || !ids.ad))
        throw new Error("Both additions must be verified paused first.");
    const snapshot = await expansionSnapshot(db, config, expansion, ["PAUSED", "PAUSED"], fetcher), hash = digest(snapshot);
    (await db.prepare("INSERT INTO post_expansion_approvals(job_id,hash,snapshot,reviewed_at,state) VALUES ($1,$2,$3,$4,'reviewed')\n    ON CONFLICT(job_id) DO UPDATE SET hash=excluded.hash,snapshot=excluded.snapshot,reviewed_at=excluded.reviewed_at\n    WHERE post_expansion_approvals.state='reviewed'").run(id, hash, JSON.stringify(snapshot), new Date().toISOString()));
    return { hash, snapshot };
}
export async function activateExpansion(db: AdsLedger, config: CreationConfig, id: string, hash: string, fetcher: typeof fetch = fetch) {
    const expansion = (await loadExpansion(db, id));
    const approval = (await db.prepare("SELECT state,hash,reviewed_at FROM post_expansion_approvals WHERE job_id=$1").get(id));
    if (expansion.state !== "paused" || expansion.ids.some(ids => !ids.ad || !ids.creative) ||
        approval?.state !== "reviewed" || approval.hash !== hash || typeof approval.reviewed_at !== "string" ||
        !Number.isFinite(Date.parse(approval.reviewed_at)) || Date.now() - Date.parse(approval.reviewed_at) > 600000) {
        throw new Error("Expansion activation approval is missing, expired or consumed.");
    }
    await checkCreationAccess(config, postLaunchTarget, fetcher);
    if (digest(await expansionSnapshot(db, config, expansion, ["PAUSED", "PAUSED"], fetcher)) !== hash)
        throw new Error("Settings changed after activation review.");
    await db.transaction(async () => {
        (await assertAccountIdle(db, id));
        if ((await db.prepare("UPDATE post_expansion_approvals SET state='sending' WHERE job_id=$1 AND hash=$2 AND state='reviewed'").run(id, hash)).changes !== 1 ||
            (await db.prepare("UPDATE post_expansions SET state='activating' WHERE id=$1 AND state='paused'").run(id)).changes !== 1) {
            throw new Error("Expansion activation was already claimed.");
        }
    });
    const statuses = ["PAUSED", "PAUSED"];
    try {
        for (const [slot, ids] of expansion.ids.entries()) {
            if (!ids.ad)
                throw new Error("Missing addition ad ID.");
            if (digest(await expansionSnapshot(db, config, expansion, statuses, fetcher)) !== hash)
                throw new Error("Settings changed during activation; further updates blocked.");
            (await db.prepare("INSERT INTO post_expansion_steps(job_id,slot,step,request,state,object_id) VALUES ($1,$2,'activate',$3,'sending',$4)")
                .run(id, slot, JSON.stringify({ status: "ACTIVE" }), ids.ad));
            const response = await fetcher(`https://graph.facebook.com/${config.version}/${ids.ad}`, {
                method: "POST", headers: { Authorization: `Bearer ${config.token}`, "Content-Type": "application/x-www-form-urlencoded" },
                body: new URLSearchParams({ status: "ACTIVE" }), cache: "no-store", redirect: "error", signal: AbortSignal.timeout(20000)
            });
            if (record(await providerJson(response, "Meta expansion activation")).success !== true)
                throw new Error("Meta did not confirm the status update.");
            statuses[slot] = "ACTIVE";
            if (digest(await expansionSnapshot(db, config, expansion, statuses, fetcher)) !== hash)
                throw new Error("Activation read-back differs from approval.");
            (await db.prepare("UPDATE post_expansion_steps SET state='confirmed' WHERE job_id=$1 AND slot=$2 AND step='activate'").run(id, slot));
        }
        (await db.prepare("UPDATE post_expansion_approvals SET state='confirmed' WHERE job_id=$1").run(id));
        (await db.prepare("UPDATE post_expansions SET state='active',problem=NULL WHERE id=$1").run(id));
    }
    catch (issue) {
        (await db.prepare("UPDATE post_expansions SET state='activation_uncertain',problem=$1 WHERE id=$2")
            .run("Activation stopped. An addition may be active and spending. Inspect Ads Manager; automatic retry and rollback are blocked.", id));
        throw issue;
    }
    return (await loadExpansion(db, id));
}
