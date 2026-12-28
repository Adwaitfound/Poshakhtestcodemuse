import { type AdsLedger } from "@/ads/ledger";
import { randomUUID } from "node:crypto";
import { buildAudienceTest,independentLabPlan,validateTestDesign,type LabPlan } from "./audience-lab";
import { searchTestInterests } from "./audience-lab-meta";
import { checkCreationAccess,type CreationConfig } from "./campaign-create";
import { checkCompleteAssets,completeStepRequest,sendCompleteStep,validateCompleteCampaign,type CompleteCampaign,type CreationStep,type StepRequest } from "./complete-campaign";
import { assertNoIncompleteExpansion } from "./complete-ledger";
import { fetchCreativeReview,type CreativeReview } from "./creative-review";
import { accountResponseJson,fetchMetaRows } from "./meta";
import { approvedPromotedObject,approvedTargeting,digest } from "./post-launch";
import { list,record,text } from "./reporting";
import { creativeConversionDomain,creativeDestination } from "./source-campaign-draft";
type TestStep = {
    key: string;
    kind: CreationStep;
    cell: string | null;
    creative: string | null;
};
export type TestLaunchReview = {
    id: string;
    reviewedAt: string;
    account: string;
    hash: string;
    plan: LabPlan;
    campaign: string;
    start: string;
    end: string;
    pixel: string;
    domain: string;
    perCellDaily: string;
    totalDaily: number;
    nominalTotal: number;
    creatives: CreativeReview[];
    steps: TestStep[];
};
export type TestLaunchJob = {
    review: TestLaunchReview;
    state: string;
    problem: string | null;
    creationHash: string;
    creationReviewedAt: string;
    objects: {
        key: string;
        kind: CreationStep;
        id: string | null;
        state: string;
        request: StepRequest;
    }[];
};
export type TestActivationReview = {
    hash: string;
    reviewedAt: string;
    snapshot: unknown;
};
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const numericId = /^\d{1,30}$/;
export function assertAudienceTestCreationAllowed(env: Record<string, string | undefined>, confirmation: unknown) {
    if (env.ADS_COMPLETE_CREATION_ENABLED !== "true" || env.ADS_AUDIENCE_TEST_CREATION_ENABLED !== "true") {
        throw new Error("Paused test creation is disabled. No Meta writes were sent.");
    }
    if (confirmation !== "yes")
        throw new Error("Approve the exact stored batch, assets, schedule and total budget first.");
}
export async function prepareAudienceTestLedger(db: AdsLedger) {
    await db.assertSchema();
}
async function audit(db: AdsLedger, job: string, event: string, step: string | null = null) {
    (await db.prepare("INSERT INTO audience_test_audit(job_id,event,step_key,created_at) VALUES ($1,$2,$3,$4)")
        .run(job, event, step, new Date().toISOString()));
}
function requireFresh(reviewedAt: string, now: number, minutes: number) {
    const timestamp = Date.parse(reviewedAt);
    if (!Number.isFinite(timestamp) || timestamp > now || now - timestamp > minutes * 60000) {
        throw new Error("The review expired. Prepare a fresh review before continuing.");
    }
}
function validateDesign(plan: LabPlan) {
    const test = buildAudienceTest(plan);
    const design = validateTestDesign(test.activeCells, plan.testVariable ?? "audience");
    if (!design.ready)
        throw new Error(design.message);
    if (test.unresolved)
        throw new Error("Every targeted cell in this batch needs real, freshly verified Meta signals.");
    if (test.activeCells.some(cell => cell.interests.some(item => item.type !== undefined &&
        !["interests", "behaviors"].includes(item.type)))) {
        throw new Error("Paused creation currently supports interests and behaviours only. Other demographics remain planning-only.");
    }
    if (new Set(plan.creatives).size !== 3 ||
        test.activeCells.some(cell => !plan.creatives.includes(cell.creative ?? ""))) {
        throw new Error("Use three distinct creative notes and assign each active cell one of those notes.");
    }
    return test;
}
function cellCampaign(review: TestLaunchReview, cellKey?: string, creative?: string): CompleteCampaign {
    const test = buildAudienceTest(review.plan);
    const cell = test.activeCells.find(cell => cell.key === cellKey) ?? test.activeCells[0]!;
    return {
        requestId: review.id, account: review.account, campaign: review.campaign,
        adset: `${cell.key} | ${cell.name.slice(0, 197 - cell.key.length)}`,
        ad: `${cell.name.slice(0, 130)} - creative ${creative ?? review.creatives[0]!.id}`,
        budget: review.perCellDaily, start: review.start, end: review.end, pixelId: review.pixel,
        creativeId: creative ?? review.creatives[0]!.id, conversionDomain: review.domain, audience: "manual", country: "IN",
        minAge: cell.age.min, maxAge: cell.age.max, gender: cell.gender
    };
}
export function testStepRequest(review: TestLaunchReview, step: TestStep, ids: Record<string, string>): StepRequest {
    const input = cellCampaign(review, step.cell ?? undefined, step.creative ?? undefined);
    const request = completeStepRequest(input, step.kind, {
        campaign: ids.campaign, adset: step.cell ? ids[`set-${step.cell}`] : undefined
    });
    request.key = `${review.id}-${step.key}`;
    if (step.kind === "campaign")
        request.body.is_adset_budget_sharing_enabled = "false";
    if (step.kind === "adset") {
        const cell = buildAudienceTest(review.plan).activeCells.find(cell => cell.key === step.cell);
        if (!cell)
            throw new Error("The requested cell is outside this batch.");
        const targeting = record(JSON.parse(request.body.targeting!));
        targeting.geo_locations = { countries: ["IN"], location_types: ["home", "recent"] };
        if (cell.interests.length) {
            const signals: Record<string, {
                id: string;
                name: string;
            }[]> = {};
            for (const item of cell.interests)
                (signals[item.type ?? "interests"] ??= []).push({ id: item.id, name: item.name });
            targeting.flexible_spec = [signals];
        }
        request.body.targeting = JSON.stringify(targeting);
        request.body.destination_type = "WEBSITE";
        request.body.bid_strategy = "LOWEST_COST_WITHOUT_CAP";
        request.body.attribution_spec = JSON.stringify([{ event_type: "CLICK_THROUGH", window_days: 7 }]);
        request.body.value_rules_applied = "false";
        request.body.is_dynamic_creative = "false";
    }
    return request;
}
async function freshAssets(config: CreationConfig, review: TestLaunchReview, fetcher: typeof fetch) {
    await checkCreationAccess(config, review.account, fetcher);
    for (const creative of review.creatives) {
        await checkCompleteAssets(config, cellCampaign(review, undefined, creative.id), fetcher);
        const current = await fetchCreativeReview(config, review.account, creative.id, fetcher);
        if (current.fingerprint !== creative.fingerprint || creativeConversionDomain(current) !== review.domain) {
            throw new Error("Creative content or destination changed. Prepare a new review.");
        }
    }
    const pages = await fetchMetaRows({ ...config, ids: [review.account] }, review.account, "promote_pages", { fields: "id,name" }, fetcher);
    for (const creative of review.creatives) {
        const page = record(JSON.parse(creative.story)).page_id;
        if (typeof page !== "string" || !pages.some(row => record(row).id === page)) {
            throw new Error("A creative Page is not returned as promotable in this account. Existing-post-only and unsupported creatives are blocked.");
        }
    }
}
async function freshSignals(config: CreationConfig, review: TestLaunchReview, fetcher: typeof fetch) {
    const checked = new Set<string>();
    for (const cell of buildAudienceTest(review.plan).activeCells)
        for (const signal of cell.interests) {
            const type = signal.type ?? "interests", key = `${type}:${signal.id}`;
            if (checked.has(key))
                continue;
            const options = await searchTestInterests({ ...config, ids: [review.account] }, review.account, signal.name, fetcher, type);
            if (!options.some(option => option.id === signal.id && option.name === signal.name)) {
                throw new Error("A saved targeting signal could not be reverified. Search and select it again.");
            }
            checked.add(key);
        }
}
export async function reviewAudienceTest(config: CreationConfig, input: {
    plan: unknown;
    campaign: string;
    start: string;
    end: string;
    pixel: string;
    creativeIds: string[];
}, fetcher: typeof fetch = fetch, now = new Date()): Promise<TestLaunchReview> {
    const plan = independentLabPlan(input.plan), test = validateDesign(plan);
    if (input.creativeIds.length !== 3 || new Set(input.creativeIds).size !== 3 ||
        input.creativeIds.some(id => !numericId.test(id)))
        throw new Error("Select three distinct existing creative IDs from the target account.");
    if (Date.parse(input.end) - Date.parse(input.start) !== Number(plan.days) * 86400000) {
        throw new Error("The exact schedule must match the test's planned number of days.");
    }
    const id = randomUUID();
    const creatives: CreativeReview[] = [];
    for (const creativeId of input.creativeIds)
        creatives.push(await fetchCreativeReview(config, plan.account, creativeId, fetcher));
    const domain = creativeConversionDomain(creatives[0]!);
    if (creatives.some(creative => creativeConversionDomain(creative) !== domain))
        throw new Error("All creatives must use the same reviewed storefront domain.");
    const review: TestLaunchReview = {
        id, reviewedAt: now.toISOString(), account: plan.account, hash: "", plan: structuredClone(plan),
        campaign: input.campaign, start: input.start, end: input.end, pixel: input.pixel, domain,
        perCellDaily: test.perCellDaily.toFixed(2), totalDaily: test.allocatedDaily, nominalTotal: test.nominalTotal,
        creatives, steps: [{ key: "campaign", kind: "campaign", cell: null, creative: null }]
    };
    const campaign = validateCompleteCampaign(cellCampaign(review), now.getTime()).campaign;
    review.campaign = `${campaign.slice(0, 155)} - ${id}`;
    for (const cell of test.activeCells) {
        review.steps.push({ key: `set-${cell.key}`, kind: "adset", cell: cell.key, creative: null });
        const selected = plan.testVariable === "creative"
            ? [creatives[plan.creatives.indexOf(cell.creative!)]!] : creatives;
        for (const [index, creative] of selected.entries()) {
            review.steps.push({ key: `ad-${cell.key}-${index + 1}`, kind: "ad", cell: cell.key, creative: creative.id });
        }
        if (plan.testVariable === "creative") {
            const destinations = new Set(review.steps.flatMap(step => step.creative
                ? [creativeDestination(creatives.find(creative => creative.id === step.creative)!)] : []));
            if (destinations.size !== 1)
                throw new Error("A creative-only test must keep the exact product/landing destination unchanged.");
        }
    }
    await freshAssets(config, review, fetcher);
    await freshSignals(config, review, fetcher);
    review.hash = digest({ ...review, hash: "" });
    return review;
}
export async function storeAudienceTestReview(db: AdsLedger, review: TestLaunchReview) {
    (await db.prepare("INSERT INTO audience_test_jobs(id,account,review,state) VALUES ($1,$2,$3,'reviewed')")
        .run(review.id, review.account, JSON.stringify(review)));
    (await audit(db, review.id, "reviewed"));
}
export async function loadAudienceTestJob(db: AdsLedger, id: string): Promise<TestLaunchJob> {
    if (!uuid.test(id))
        throw new Error("Enter a valid saved test review ID.");
    const row = (await db.prepare("SELECT review,state,problem FROM audience_test_jobs WHERE id=$1").get(id));
    if (!row || typeof row.review !== "string" || typeof row.state !== "string")
        throw new Error("Test review not found in the persistent ledger.");
    const review = JSON.parse(row.review) as TestLaunchReview;
    if (review.id !== id || digest({ ...review, hash: "" }) !== review.hash)
        throw new Error("The saved test review is inconsistent.");
    const objects = (await db.prepare("SELECT step_key,kind,state,object_id,request FROM audience_test_steps WHERE job_id=$1 ORDER BY ledger_sequence").all(id)).map(value => {
        const step = review.steps.find(step => step.key === value.step_key);
        if (!step || value.kind !== step.kind || typeof value.state !== "string" || typeof value.request !== "string")
            throw new Error("The test ledger is inconsistent.");
        return { key: step.key, kind: step.kind, state: value.state, id: typeof value.object_id === "string" ? value.object_id : null,
            request: JSON.parse(value.request) as StepRequest };
    });
    const approval = (await db.prepare("SELECT hash,reviewed_at FROM audience_test_creation_reviews WHERE job_id=$1").get(id));
    return { review, objects, state: row.state, problem: typeof row.problem === "string" ? row.problem : null,
        creationHash: typeof approval?.hash === "string" ? approval.hash : review.hash,
        creationReviewedAt: typeof approval?.reviewed_at === "string" ? approval.reviewed_at : review.reviewedAt };
}
function objectIds(job: TestLaunchJob) {
    return Object.fromEntries(job.objects.flatMap(object => object.id ? [[object.key, object.id]] : []));
}
async function get(config: CreationConfig, account: string, id: string, fields: string, fetcher: typeof fetch) {
    return record(await accountResponseJson(await fetcher(`https://graph.facebook.com/${config.version}/${id}?${new URLSearchParams({ fields })}`, {
        headers: { Authorization: `Bearer ${config.token}` }, cache: "no-store", redirect: "error", signal: AbortSignal.timeout(20000)
    }), account, "audience-test verification"));
}
async function verifyObject(config: CreationConfig, review: TestLaunchReview, step: TestStep, id: string, ids: Record<string, string>, fetcher: typeof fetch) {
    if (!numericId.test(id))
        throw new Error("Invalid created Meta object ID.");
    const fields = step.kind === "campaign"
        ? "id,account_id,name,status,objective,buying_type,special_ad_categories,daily_budget,lifetime_budget,is_adset_budget_sharing_enabled"
        : step.kind === "adset"
            ? "id,account_id,name,status,campaign_id,daily_budget,lifetime_budget,start_time,end_time,billing_event,optimization_goal,promoted_object,targeting,bid_strategy,destination_type,attribution_spec,value_rule_set_id,value_rules_applied,is_dynamic_creative"
            : "id,account_id,name,status,adset_id,creative{id},conversion_domain";
    const row = await get(config, review.account, id, fields, fetcher);
    const expected = testStepRequest(review, step, ids).body;
    if (row.id !== id || row.account_id !== review.account || row.status !== "PAUSED" || row.name !== expected.name) {
        throw new Error("A test object's account, name or PAUSED status differs from approval.");
    }
    if (step.kind === "campaign") {
        if (row.objective !== expected.objective || row.buying_type !== expected.buying_type ||
            digest(row.special_ad_categories) !== digest([]) || row.is_adset_budget_sharing_enabled !== false ||
            Number(row.daily_budget ?? 0) !== 0 || Number(row.lifetime_budget ?? 0) !== 0) {
            throw new Error("The test campaign budget controls differ from approval.");
        }
    }
    else if (step.kind === "adset") {
        if (row.campaign_id !== ids.campaign || String(row.daily_budget) !== expected.daily_budget ||
            Number(row.lifetime_budget ?? 0) !== 0 || Date.parse(text(row.start_time)) !== Date.parse(review.start) ||
            Date.parse(text(row.end_time)) !== Date.parse(review.end) || row.billing_event !== expected.billing_event ||
            row.optimization_goal !== expected.optimization_goal || row.bid_strategy !== expected.bid_strategy ||
            row.destination_type !== expected.destination_type || row.is_dynamic_creative !== false ||
            row.value_rule_set_id != null || row.value_rules_applied !== false ||
            digest(row.attribution_spec) !== digest(JSON.parse(expected.attribution_spec!)) ||
            digest(approvedPromotedObject(row.promoted_object)) !== digest(JSON.parse(expected.promoted_object!)) ||
            digest(approvedTargeting(row.targeting)) !== digest(JSON.parse(expected.targeting!))) {
            throw new Error("Test targeting, value rules, budget, schedule or Purchase attribution differ from approval.");
        }
    }
    else if (row.adset_id !== expected.adset_id || record(row.creative).id !== step.creative ||
        row.conversion_domain !== review.domain)
        throw new Error("The test ad's parent, creative or destination differs from approval.");
    return row;
}
async function exactChildren(config: CreationConfig, account: string, parent: string, edge: string, expected: string[], fetcher: typeof fetch) {
    const payload = await get(config, account, `${parent}/${edge}`, "id", fetcher);
    if (record(payload.paging ?? {}).next ||
        digest(list(payload.data).map(value => text(record(value).id)).sort()) !== digest([...expected].sort())) {
        throw new Error("The test has unexpected or incomplete child inventory.");
    }
}
export async function audienceTestSnapshot(config: CreationConfig, job: TestLaunchJob, fetcher: typeof fetch = fetch) {
    const ids = objectIds(job), snapshot: Record<string, unknown> = {};
    for (const step of job.review.steps) {
        const id = ids[step.key];
        if (!id)
            throw new Error("Every test step must have a confirmed object before activation review.");
        snapshot[step.key] = await verifyObject(config, job.review, step, id, ids, fetcher);
    }
    await exactChildren(config, job.review.account, ids.campaign!, "adsets", job.review.steps.filter(step => step.kind === "adset").map(step => ids[step.key]!), fetcher);
    await exactChildren(config, job.review.account, ids.campaign!, "ads", job.review.steps.filter(step => step.kind === "ad").map(step => ids[step.key]!), fetcher);
    for (const step of job.review.steps.filter(step => step.kind === "adset")) {
        await exactChildren(config, job.review.account, ids[step.key]!, "ads", job.review.steps.filter(ad => ad.kind === "ad" && ad.cell === step.cell).map(ad => ids[ad.key]!), fetcher);
    }
    return snapshot;
}
async function assertAccountIdle(db: AdsLedger, account: string, except: string) {
    (await assertNoIncompleteExpansion(db, account, except));
    if ((await db.prepare("SELECT id FROM audience_test_jobs WHERE account=$1 AND id<>$2 AND state NOT IN ('reviewed','paused') LIMIT 1").get(account, except))) {
        throw new Error("Another audience test has an incomplete or unknown outcome. Inspect its ledger first.");
    }
    for (const table of ["post_launch_jobs", "complete_campaign_jobs"]) {
        if (!(await db.prepare("SELECT table_name AS name FROM information_schema.tables WHERE table_schema='ads_control' AND table_name=$1").get(table)))
            continue;
        const conflict = table === "post_launch_jobs"
            ? (await db.prepare("SELECT id FROM post_launch_jobs WHERE account=$1 AND state NOT IN ('reviewed','paused','active') LIMIT 1").get(account)) : (await db.prepare("SELECT id FROM complete_campaign_jobs j WHERE account=$1\n          AND NOT EXISTS (SELECT 1 FROM complete_campaign_resolutions r WHERE r.job_id=j.id)\n          AND (SELECT COUNT(*) FROM complete_campaign_steps s WHERE s.job_id=j.id AND s.status='confirmed')<3 LIMIT 1").get(account));
        if (conflict)
            throw new Error("Another campaign workflow in this account is incomplete. Inspect its ledger first.");
    }
}
export async function createPausedAudienceTest(db: AdsLedger, config: CreationConfig, id: string, hash: string, fetcher: typeof fetch = fetch, now = new Date()) {
    const began = Date.now(), currentTime = () => now.getTime() + Date.now() - began;
    const job = (await loadAudienceTestJob(db, id)), review = job.review;
    if (!["reviewed", "stopped"].includes(job.state) || job.creationHash !== hash)
        throw new Error("This test review is not eligible for creation. Refresh its ledger.");
    requireFresh(job.creationReviewedAt, now.getTime(), 24 * 60);
    validateCompleteCampaign(cellCampaign(review), now.getTime());
    validateDesign(review.plan);
    await freshAssets(config, review, fetcher);
    await freshSignals(config, review, fetcher);
    const worker = randomUUID();
    await db.transaction(async () => {
        (await assertAccountIdle(db, review.account, id));
        if ((await loadAudienceTestJob(db, id)).creationHash !== hash)
            throw new Error("The approval changed concurrently. Review again.");
        if ((await db.prepare("UPDATE audience_test_jobs SET state='creating',problem=NULL,worker=$1,heartbeat=$2 WHERE id=$3 AND state IN ('reviewed','stopped')")
            .run(worker, Date.now(), id)).changes !== 1) {
            throw new Error("Creation is already running. Do not resubmit.");
        }
        (await audit(db, id, "creation-claimed"));
    });
    async function heartbeat() {
        const now = Date.now();
        requireFresh(job.creationReviewedAt, currentTime(), 24 * 60);
        validateCompleteCampaign(cellCampaign(review), currentTime());
        if ((await db.prepare("UPDATE audience_test_jobs SET heartbeat=$1 WHERE id=$2 AND state='creating' AND worker=$3\n      AND heartbeat>=$4").run(now, id, worker, now - 300000)).changes !== 1) {
            throw new Error("The creation worker expired or was stopped. Inspect the ledger; no further sends are allowed.");
        }
    }
    const ids = objectIds(job);
    try {
        for (const step of review.steps) {
            (await heartbeat());
            const current = (await loadAudienceTestJob(db, id));
            const prior = current.objects.find(object => object.key === step.key);
            const request = testStepRequest(review, step, ids);
            if (prior && digest(prior.request) !== digest(request))
                throw new Error("The saved step request changed. No resubmission is allowed.");
            if (prior && !prior.id)
                throw new Error("A request has an unknown outcome. Reconcile its exact Meta object ID; no automatic retry is allowed.");
            for (const preceding of review.steps.filter(previous => ids[previous.key] &&
                (previous.key === "campaign" || previous.key === `set-${step.cell}`))) {
                await verifyObject(config, review, preceding, ids[preceding.key]!, ids, fetcher);
            }
            let objectId = prior?.id;
            if (!prior) {
                (await heartbeat());
                (await db.prepare("INSERT INTO audience_test_steps(job_id,step_key,kind,request,state) VALUES ($1,$2,$3,$4,'sending')")
                    .run(id, step.key, step.kind, JSON.stringify(request)));
                (await audit(db, id, "request-recorded", step.key));
                objectId = await sendCompleteStep(config, review.account, request, fetcher);
                (await db.prepare("UPDATE audience_test_steps SET object_id=$1,state='returned' WHERE job_id=$2 AND step_key=$3 AND state='sending' AND object_id IS NULL")
                    .run(objectId, id, step.key));
            }
            (await heartbeat());
            if (!objectId)
                throw new Error("The step outcome is unknown.");
            ids[step.key] = objectId;
            await verifyObject(config, review, step, objectId, ids, fetcher);
            (await db.prepare("UPDATE audience_test_steps SET state='confirmed' WHERE job_id=$1 AND step_key=$2").run(id, step.key));
            (await audit(db, id, "confirmed-paused", step.key));
        }
        await freshAssets(config, review, fetcher);
        await audienceTestSnapshot(config, (await loadAudienceTestJob(db, id)), fetcher);
        (await heartbeat());
        (await db.prepare("UPDATE audience_test_jobs SET state='paused',problem=NULL,worker=NULL,heartbeat=NULL WHERE id=$1 AND worker=$2")
            .run(id, worker));
        (await audit(db, id, "paused-complete"));
    }
    catch (issue) {
        (await db.prepare("UPDATE audience_test_jobs SET state='stopped',problem=$1,worker=NULL,heartbeat=NULL WHERE id=$2 AND worker=$3")
            .run("Creation stopped. Earlier objects may exist; known IDs can be reread, unknown requests must be reconciled without resending.", id, worker));
        (await audit(db, id, "creation-stopped"));
        throw issue;
    }
    return (await loadAudienceTestJob(db, id));
}
export async function stopInterruptedAudienceTest(db: AdsLedger, id: string, now = Date.now()) {
    (await loadAudienceTestJob(db, id));
    if (!Number.isSafeInteger(now))
        throw new Error("Invalid recovery time.");
    await db.transaction(async () => {
        if ((await db.prepare("UPDATE audience_test_jobs SET state='stopped',worker=NULL,heartbeat=NULL,problem=$1\n      WHERE id=$2 AND state='creating' AND heartbeat IS NOT NULL AND heartbeat<$3")
            .run("An expired creation worker was stopped locally. Meta objects may exist. Reconcile unknown IDs before continuation; no request was resent.", id, now - 300000)).changes !== 1)
            throw new Error("The worker is still recent or not creating. Wait five minutes after its last activity, then inspect again.");
        (await audit(db, id, "expired-worker-stopped-no-resend"));
    });
    return (await loadAudienceTestJob(db, id));
}
export async function reconcileAudienceTestObject(db: AdsLedger, config: CreationConfig, id: string, stepKey: string, objectId: string, fetcher: typeof fetch = fetch) {
    const job = (await loadAudienceTestJob(db, id));
    const step = job.review.steps.find(step => step.key === stepKey);
    const object = job.objects.find(object => object.key === stepKey);
    if (job.state !== "stopped" || !step || !object || object.state === "confirmed" ||
        !numericId.test(objectId) || object.id && object.id !== objectId)
        throw new Error("This stopped step is not eligible for reconciliation.");
    const ids = objectIds(job);
    if (digest(object.request) !== digest(testStepRequest(job.review, step, ids)))
        throw new Error("The recorded request differs from the immutable review.");
    await verifyObject(config, job.review, step, objectId, ids, fetcher);
    await db.transaction(async () => {
        if ((await db.prepare("UPDATE audience_test_steps SET object_id=$1,state='confirmed' WHERE job_id=$2 AND step_key=$3\n      AND state IN ('sending','returned') AND (object_id IS NULL OR object_id=$4)\n      AND EXISTS (SELECT 1 FROM audience_test_jobs WHERE id=$5 AND state='stopped')")
            .run(objectId, id, stepKey, objectId, id)).changes !== 1)
            throw new Error("The reconciliation changed concurrently. Refresh the ledger.");
        (await audit(db, id, "reconciled-paused", stepKey));
    });
    return (await loadAudienceTestJob(db, id));
}
export async function refreshAudienceTestCreationReview(db: AdsLedger, config: CreationConfig, id: string, fetcher: typeof fetch = fetch, now = new Date()) {
    const job = (await loadAudienceTestJob(db, id));
    if (!["reviewed", "stopped"].includes(job.state) || job.objects.some(object => !object.id)) {
        throw new Error("Only an idle review with no unknown object IDs can be refreshed. Reconcile uncertain outcomes first.");
    }
    validateCompleteCampaign(cellCampaign(job.review), now.getTime());
    validateDesign(job.review.plan);
    await freshAssets(config, job.review, fetcher);
    await freshSignals(config, job.review, fetcher);
    const ids = objectIds(job);
    for (const object of job.objects) {
        const step = job.review.steps.find(step => step.key === object.key)!;
        if (digest(object.request) !== digest(testStepRequest(job.review, step, ids)))
            throw new Error("The saved step request changed.");
        await verifyObject(config, job.review, step, object.id!, ids, fetcher);
    }
    const reviewedAt = now.toISOString(), hash = digest({ review: job.review.hash, ids, reviewedAt });
    await db.transaction(async () => {
        const current = (await loadAudienceTestJob(db, id));
        if (current.state !== job.state || digest(current.objects) !== digest(job.objects))
            throw new Error("The batch changed during review. Reload its ledger.");
        (await db.prepare("INSERT INTO audience_test_creation_reviews(job_id,hash,reviewed_at) VALUES ($1,$2,$3)\n      ON CONFLICT(job_id) DO UPDATE SET hash=excluded.hash,reviewed_at=excluded.reviewed_at").run(id, hash, reviewedAt));
        (await audit(db, id, "unchanged-creation-review-refreshed"));
    });
    return (await loadAudienceTestJob(db, id));
}
export async function reviewAudienceTestActivation(db: AdsLedger, config: CreationConfig, id: string, fetcher: typeof fetch = fetch, now = new Date()): Promise<TestActivationReview> {
    const job = (await loadAudienceTestJob(db, id));
    if (job.state !== "paused" || job.objects.some(object => object.state !== "confirmed"))
        throw new Error("Only a completely verified paused test can be reviewed.");
    validateCompleteCampaign(cellCampaign(job.review), now.getTime());
    await freshAssets(config, job.review, fetcher);
    const snapshot = await audienceTestSnapshot(config, job, fetcher);
    const result = { snapshot, hash: digest({ review: job.review.hash, snapshot }), reviewedAt: now.toISOString() };
    (await db.prepare("INSERT INTO audience_test_activation_reviews(job_id,hash,snapshot,reviewed_at) VALUES ($1,$2,$3,$4)\n    ON CONFLICT(job_id) DO UPDATE SET hash=excluded.hash,snapshot=excluded.snapshot,reviewed_at=excluded.reviewed_at")
        .run(id, result.hash, JSON.stringify(snapshot), result.reviewedAt));
    (await audit(db, id, "activation-reviewed-no-writes"));
    return result;
}
