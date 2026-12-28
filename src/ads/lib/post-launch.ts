import { type AdsLedger } from "@/ads/ledger";
import { createHash,randomUUID } from "node:crypto";
import { checkCreationAccess,type CreationConfig } from "./campaign-create";
import { checkCompleteAssets,completeStepRequest,creationResponseError,sendCompleteStep,validateCompleteCampaign,type CompleteCampaign,type CreationStep } from "./complete-campaign";
import { assertNoIncompleteExpansion } from "./complete-ledger";
import { fetchCreativeReview,type CreativeReview } from "./creative-review";
import { fetchExistingPagePost } from "./existing-page-post";
import { accountResponseJson,fetchMetaRows } from "./meta";
import { list,providerJson,record,text } from "./reporting";
import { sourceCampaignDraft } from "./source-campaign-draft";
export const postLaunchTarget = "1556543769812764";
export type PostReview = {
    id: string;
    createdAt: string;
    sourceAccount: string;
    sourceAd: string;
    sourceName: string;
    sourceCreative: string;
    fingerprint: string;
    post: string;
    postFingerprint: string;
    page: string;
    pageName: string;
    pixelName: string;
    creativeName: string;
    story: string;
    variants: string | null;
    plan: CompleteCampaign;
};
export type LaunchIds = {
    creative?: string;
    campaign?: string;
    adset?: string;
    ad?: string;
};
export type LaunchJob = {
    review: PostReview;
    state: string;
    ids: LaunchIds;
    problem: string | null;
    blockedStep: string | null;
    activationPlan?: CompleteCampaign;
};
export function digest(value: unknown): string {
    function stable(item: unknown): string {
        if (item === null || typeof item !== "object")
            return JSON.stringify(item);
        if (Array.isArray(item))
            return `[${item.map(stable).join(",")}]`;
        const obj = record(item);
        return `{${Object.keys(obj).sort().map(key => `${JSON.stringify(key)}:${stable(obj[key])}`).join(",")}}`;
    }
    return createHash("sha256").update(stable(value)).digest("hex");
}
export function sourcePostFingerprint(creative: CreativeReview) {
    const story = record(JSON.parse(creative.story));
    if (story.video_data && typeof story.video_data === "object" && !Array.isArray(story.video_data)) {
        const video = record(story.video_data);
        if (typeof video.video_id === "string" && /^\d+$/.test(video.video_id) &&
            typeof video.image_hash === "string" && /^[a-f0-9]{32}$/i.test(video.image_hash)) {
            delete video.image_url;
        }
    }
    return digest({ id: creative.id, account: creative.account, name: creative.name, title: creative.title,
        body: creative.body, story, variants: creative.assetFeed ? JSON.parse(creative.assetFeed) : null });
}
async function get(config: CreationConfig, path: string, fields: string, fetcher: typeof fetch, account = postLaunchTarget) {
    const url = new URL(`https://graph.facebook.com/${config.version}/${path}`);
    url.searchParams.set("fields", fields);
    return record(await accountResponseJson(await fetcher(url.toString(), {
        headers: { Authorization: `Bearer ${config.token}` }, cache: "no-store", redirect: "error", signal: AbortSignal.timeout(20000)
    }), account, "launch verification"));
}
export async function reviewPostLaunch(config: CreationConfig, sourceAccount: string, sourceAd: string, budget: string, fetcher: typeof fetch = fetch, now = new Date()): Promise<PostReview> {
    if (sourceAccount === postLaunchTarget)
        throw new Error("Choose a source ad from the other approved account.");
    const source = await sourceCampaignDraft(config, sourceAccount, sourceAd, fetcher, now);
    const creative = await fetchCreativeReview(config, sourceAccount, source.creativeId, fetcher);
    const identity = await get(config, source.creativeId, "id,account_id,effective_object_story_id", fetcher, sourceAccount);
    const post = text(identity.effective_object_story_id);
    if (text(identity.id) !== source.creativeId || text(identity.account_id) !== sourceAccount ||
        !/^\d+_\d+$/.test(post))
        throw new Error("Meta did not return a reusable Page post for this creative.");
    const page = post.split("_")[0];
    if (text(record(JSON.parse(creative.story)).page_id) !== page)
        throw new Error("The source Page and post do not match.");
    const pagePost = await fetchExistingPagePost(config, post, fetcher);
    await checkCreationAccess(config, postLaunchTarget, fetcher);
    const [account, pages, pixels] = await Promise.all([
        get(config, `act_${postLaunchTarget}`, "id,currency,timezone_name,account_status", fetcher),
        fetchMetaRows({ ...config, ids: [postLaunchTarget] }, postLaunchTarget, "promote_pages", { fields: "id,name" }, fetcher),
        fetchMetaRows({ ...config, ids: [postLaunchTarget] }, postLaunchTarget, "adspixels", { fields: "id,name" }, fetcher)
    ]);
    if (account.id !== `act_${postLaunchTarget}` || account.currency !== "INR" ||
        account.timezone_name !== "Asia/Kolkata" || Number(account.account_status) !== 1)
        throw new Error("PoshakhINR must be active, INR and in India time.");
    const matchingPage = pages.map(record).find(row => row.id === page);
    const pixel = pixels.map(record).find(row => row.id === source.pixelId);
    if (!matchingPage || !pixel)
        throw new Error("PoshakhINR did not return the source Page and Purchase pixel.");
    const id = randomUUID();
    const plan = validateCompleteCampaign({ ...source, requestId: id, account: postLaunchTarget, budget,
        campaign: `PoshakhINR - ${source.ad.slice(0, 100)} - post test` }, now.getTime());
    return { id, createdAt: now.toISOString(), sourceAccount, sourceAd, sourceName: source.ad.replace(/ - existing creative test$/, ""),
        sourceCreative: source.creativeId, fingerprint: sourcePostFingerprint(creative), post, postFingerprint: digest(pagePost), page,
        pageName: text(matchingPage.name), pixelName: text(pixel.name), creativeName: creative.name,
        story: JSON.stringify({ existing_page_post: pagePost }, null, 2), variants: creative.assetFeed, plan };
}
export async function preparePostLedger(db: AdsLedger) {
    await db.assertSchema();
}
export async function reviewCorrectedCampaign(db: AdsLedger, config: CreationConfig, id: string, fetcher: typeof fetch = fetch) {
    const job = (await loadPostJob(db, id));
    const recovery = (await db.prepare("SELECT state,http_status,code FROM post_launch_recoveries WHERE job_id=$1").get(id));
    const original = (await db.prepare("SELECT request,state,object_id FROM post_launch_steps WHERE job_id=$1 AND step='campaign'").get(id));
    if (job.state !== "stopped" || job.blockedStep !== "campaign" || !original || typeof original.request !== "string" ||
        original.object_id !== null || recovery?.state !== "rejected" || recovery.http_status !== 400 || recovery.code !== 100) {
        throw new Error("A corrected request requires the one-time exact recovery to have returned an explicit parameter rejection.");
    }
    validateCompleteCampaign(job.review.plan);
    const matches = await fetchMetaRows({ ...config, ids: [postLaunchTarget] }, postLaunchTarget, "campaigns", {
        fields: "id,name", filtering: JSON.stringify([{ field: "name", operator: "EQUAL", value: job.review.plan.campaign }])
    }, fetcher);
    if (matches.length)
        throw new Error("A matching campaign exists. Resolve its identity before creating a replacement.");
    const request = postStepRequest(job.review.plan, "campaign", {});
    request.key = `${id}-campaign-r2`;
    const old = record(JSON.parse(original.request));
    if (old.key !== `${id}-campaign` || digest(old.body) !== digest(completeStepRequest(job.review.plan, "campaign", {}).body)) {
        throw new Error("Only the original request missing the explicit budget-sharing setting can be corrected here.");
    }
    const hash = digest(request);
    (await db.prepare("INSERT INTO post_launch_campaign_revisions(job_id,original_request,replacement_request,hash,state,reviewed_at)\n    VALUES ($1,$2,$3,$4,'reviewed',$5) ON CONFLICT(job_id) DO NOTHING")
        .run(id, original.request, JSON.stringify(request), hash, new Date().toISOString()));
    const saved = (await db.prepare("SELECT state,hash FROM post_launch_campaign_revisions WHERE job_id=$1").get(id));
    if (saved?.state !== "reviewed" || saved.hash !== hash)
        throw new Error("A correction is already submitted or differs from review.");
    return { request, hash };
}
export async function createCorrectedCampaign(db: AdsLedger, config: CreationConfig, id: string, approvedHash: string, fetcher: typeof fetch = fetch) {
    const job = (await loadPostJob(db, id));
    const fresh = await reviewCorrectedCampaign(db, config, id, fetcher);
    if (fresh.hash !== approvedHash)
        throw new Error("The corrected request does not match approval.");
    if (sourcePostFingerprint(await fetchCreativeReview(config, job.review.sourceAccount, job.review.sourceCreative, fetcher)) !== job.review.fingerprint ||
        digest(await fetchExistingPagePost(config, job.review.post, fetcher)) !== job.review.postFingerprint)
        throw new Error("The approved source changed.");
    await checkCreationAccess(config, postLaunchTarget, fetcher);
    if (!job.ids.creative)
        throw new Error("The imported creative ID is missing.");
    await verifyImported(config, job.review, job.ids.creative, fetcher);
    await db.transaction(async () => {
        (await assertNoIncompleteExpansion(db, postLaunchTarget));
        if ((await db.prepare("UPDATE post_launch_campaign_revisions SET state='sending' WHERE job_id=$1 AND hash=$2 AND state='reviewed'")
            .run(id, approvedHash)).changes !== 1)
            throw new Error("The corrected request was already claimed.");
        if ((await db.prepare("UPDATE post_launch_jobs SET state='creating' WHERE id=$1 AND state='stopped'").run(id)).changes !== 1)
            throw new Error("The creation is already claimed.");
        (await db.prepare("UPDATE post_launch_steps SET request=$1,state='sending' WHERE job_id=$2 AND step='campaign' AND object_id IS NULL")
            .run(JSON.stringify(fresh.request), id));
    });
    try {
        const campaign = await sendCompleteStep(config, postLaunchTarget, fresh.request, fetcher);
        (await db.prepare("UPDATE post_launch_steps SET object_id=$1,state='returned' WHERE job_id=$2 AND step='campaign'").run(campaign, id));
        await verifyLaunchObject(config, job.review.plan, { ...job.ids, campaign }, "campaign", "PAUSED", fetcher);
        (await db.prepare("UPDATE post_launch_steps SET state='confirmed' WHERE job_id=$1 AND step='campaign'").run(id));
        (await db.prepare("UPDATE post_launch_campaign_revisions SET state='confirmed' WHERE job_id=$1").run(id));
        (await db.prepare("UPDATE post_launch_jobs SET state='stopped',problem=NULL WHERE id=$1").run(id));
    }
    catch (issue) {
        (await db.prepare("UPDATE post_launch_jobs SET state='stopped',problem=$1 WHERE id=$2")
            .run("The corrected campaign request stopped. Inspect the ledger and Ads Manager; no automatic retry was sent.", id));
        throw issue;
    }
    return (await createPostLaunch(db, config, id, fetcher));
}
export async function recoverPostCampaign(db: AdsLedger, config: CreationConfig, id: string, fetcher: typeof fetch = fetch) {
    const job = (await loadPostJob(db, id));
    if (job.state !== "stopped" || job.blockedStep !== "campaign" || !job.ids.creative)
        throw new Error("This job is not eligible for campaign-result recovery.");
    const row = (await db.prepare("SELECT request,state,object_id FROM post_launch_steps WHERE job_id=$1 AND step='campaign'").get(id));
    if (!row || typeof row.request !== "string" || row.state !== "sending" || row.object_id !== null)
        throw new Error("The original unknown campaign request is not available.");
    const request = record(JSON.parse(row.request)), body = record(request.body);
    const expected = completeStepRequest(job.review.plan, "campaign", {}).body;
    if (request.edge !== "campaigns" || request.key !== `${id}-campaign` || digest(body) !== digest(expected)) {
        throw new Error("Recovery requires the exact original paused campaign request and key.");
    }
    await checkCreationAccess(config, postLaunchTarget, fetcher);
    await verifyImported(config, job.review, job.ids.creative, fetcher);
    await db.transaction(async () => {
        (await assertNoIncompleteExpansion(db, postLaunchTarget));
        (await db.prepare("INSERT INTO post_launch_recoveries(job_id,request,started_at,state) VALUES ($1,$2,$3,'sending')")
            .run(id, row.request, new Date().toISOString()));
        if ((await db.prepare("UPDATE post_launch_jobs SET state='recovering' WHERE id=$1 AND state='stopped'").run(id)).changes !== 1)
            throw new Error("The job is already claimed.");
    });
    try {
        const response = await fetcher(`https://graph.facebook.com/${config.version}/act_${postLaunchTarget}/campaigns`, {
            method: "POST", headers: { Authorization: `Bearer ${config.token}`, "Content-Type": "application/x-www-form-urlencoded",
                "X-Client-Idempotent-Key": `${id}-campaign` },
            body: new URLSearchParams(Object.fromEntries(Object.entries(body).map(([key, value]) => {
                if (typeof value !== "string")
                    throw new Error("Invalid original request body.");
                return [key, value];
            }))), cache: "no-store", redirect: "error", signal: AbortSignal.timeout(20000)
        });
        const result = record(await response.json());
        if (response.ok) {
            const campaign = text(result.id);
            if (!/^\d+$/.test(campaign))
                throw new Error("Meta did not return a campaign ID.");
            (await db.prepare("UPDATE post_launch_steps SET object_id=$1,state='returned' WHERE job_id=$2 AND step='campaign'").run(campaign, id));
            (await db.prepare("UPDATE post_launch_recoveries SET state='returned',http_status=$1 WHERE job_id=$2").run(response.status, id));
            (await db.prepare("UPDATE post_launch_jobs SET state='stopped',problem=$1 WHERE id=$2")
                .run("The exact idempotent recovery returned a campaign ID. Read-back verification is required before continuing.", id));
            return { status: "returned", campaign };
        }
        const error = record(result.error);
        const code = typeof error.code === "number" && Number.isSafeInteger(error.code) ? error.code : null;
        const subcode = typeof error.error_subcode === "number" && Number.isSafeInteger(error.error_subcode) ? error.error_subcode : null;
        const sharingRequired = code === 100 && typeof error.message === "string" &&
            error.message.includes("is_adset_budget_sharing_enabled");
        (await db.prepare("UPDATE post_launch_recoveries SET state='rejected',http_status=$1,code=$2,subcode=$3,sharing_field_required=$4 WHERE job_id=$5")
            .run(response.status, code, subcode, sharingRequired ? 1 : 0, id));
        (await db.prepare("UPDATE post_launch_jobs SET state='stopped',problem=$1 WHERE id=$2")
            .run(`The exact original request returned HTTP ${response.status}${code === null ? "" : `, Meta code ${code}`}${subcode === null ? "" : ` / ${subcode}`}. No later steps were started.`, id));
        return { status: "rejected", http: response.status, code, subcode, sharingRequired };
    }
    catch (issue) {
        (await db.prepare("UPDATE post_launch_jobs SET state='stopped',problem=$1 WHERE id=$2")
            .run("The one-time exact idempotent recovery is uncertain. Further recovery is blocked; inspect the ledger and Ads Manager.", id));
        throw issue;
    }
}
export async function storePostReview(db: AdsLedger, review: PostReview) {
    (await db.prepare("INSERT INTO post_launch_jobs(id,account,review,state) VALUES ($1,$2,$3,'reviewed')")
        .run(review.id, review.plan.account, JSON.stringify(review)));
}
export async function loadPostJob(db: AdsLedger, id: string): Promise<LaunchJob> {
    if (!/^[0-9a-f-]{36}$/i.test(id))
        throw new Error("Invalid launch review ID.");
    const row = (await db.prepare("SELECT review,state,problem FROM post_launch_jobs WHERE id=$1").get(id));
    if (!row || typeof row.review !== "string" || typeof row.state !== "string")
        throw new Error("Launch review not found in the persistent ledger.");
    const review = JSON.parse(row.review) as PostReview;
    const ids: LaunchIds = {};
    let blockedStep: string | null = null;
    for (const step of ["creative", "campaign", "adset", "ad"] as const) {
        const entry = (await db.prepare("SELECT object_id,state FROM post_launch_steps WHERE job_id=$1 AND step=$2").get(id, step));
        if (entry && typeof entry.object_id === "string")
            ids[step] = entry.object_id;
        if (entry?.state === "sending" && !entry.object_id)
            blockedStep = step;
    }
    const revision = (await db.prepare("SELECT plan FROM post_launch_activation_revisions WHERE job_id=$1").get(id));
    return { review, ids, state: row.state, problem: typeof row.problem === "string" ? row.problem : null, blockedStep,
        ...(typeof revision?.plan === "string" ? { activationPlan: JSON.parse(revision.plan) as CompleteCampaign } : {}) };
}
export async function claimPostCreation(db: AdsLedger, job: LaunchJob, now = Date.now()) {
    validateCompleteCampaign(job.review.plan, now);
    if (now - Date.parse(job.review.createdAt) > 86400000)
        throw new Error("This review is over a day old. Prepare a new review.");
    await db.transaction(async () => {
        (await assertNoIncompleteExpansion(db, postLaunchTarget));
        const conflict = (await db.prepare("SELECT id FROM post_launch_jobs WHERE account=$1 AND id<>$2 AND state NOT IN ('reviewed','paused','active') LIMIT 1")
            .get(postLaunchTarget, job.review.id));
        if (conflict)
            throw new Error("Another post launch in this account is incomplete. Inspect its ledger before proceeding.");
        const table = (await db.prepare("SELECT table_name AS name FROM information_schema.tables WHERE table_schema='ads_control' AND table_name='complete_campaign_jobs'").get());
        if (table) {
            const incomplete = (await db.prepare("SELECT id FROM complete_campaign_jobs j WHERE account=$1 AND\n        NOT EXISTS (SELECT 1 FROM complete_campaign_resolutions r WHERE r.job_id=j.id) AND\n        (SELECT COUNT(*) FROM complete_campaign_steps s WHERE s.job_id=j.id AND s.status='confirmed')<3 LIMIT 1").get(postLaunchTarget));
            if (incomplete)
                throw new Error("An earlier complete campaign is incomplete. Inspect the existing creation ledger.");
        }
        if ((await db.prepare("UPDATE post_launch_jobs SET state='creating',problem=NULL WHERE id=$1 AND state IN ('reviewed','stopped')").run(job.review.id)).changes !== 1) {
            throw new Error("This job is already running, paused or uncertain. Refresh its status; do not resend.");
        }
    });
}
export async function verifyImported(config: CreationConfig, review: PostReview, id: string, fetcher: typeof fetch) {
    const creative = await get(config, id, "id,account_id,object_story_id,effective_object_story_id", fetcher);
    if (creative.id !== id || creative.account_id !== postLaunchTarget ||
        (creative.effective_object_story_id ?? creative.object_story_id) !== review.post)
        throw new Error("Meta did not confirm the imported creative and exact Page post.");
}
export async function verifyPostSource(config: CreationConfig, review: PostReview, fetcher: typeof fetch = fetch) {
    const source = await fetchCreativeReview(config, review.sourceAccount, review.sourceCreative, fetcher);
    const identity = await get(config, review.sourceCreative, "id,account_id,effective_object_story_id", fetcher, review.sourceAccount);
    if (sourcePostFingerprint(source) !== review.fingerprint || identity.effective_object_story_id !== review.post ||
        identity.id !== review.sourceCreative || identity.account_id !== review.sourceAccount)
        throw new Error("The source creative changed. Prepare a new review.");
    if (digest(await fetchExistingPagePost(config, review.post, fetcher)) !== review.postFingerprint)
        throw new Error("The existing Page post changed since approval. Prepare a new review.");
}
export async function createPostLaunch(db: AdsLedger, config: CreationConfig, id: string, fetcher: typeof fetch = fetch) {
    const job = (await loadPostJob(db, id)), review = job.review;
    await verifyPostSource(config, review, fetcher);
    await checkCreationAccess(config, postLaunchTarget, fetcher);
    (await claimPostCreation(db, job));
    const ids = job.ids;
    try {
        for (const step of ["creative", "campaign", "adset", "ad"] as const) {
            const prior = (await db.prepare("SELECT state,object_id FROM post_launch_steps WHERE job_id=$1 AND step=$2").get(id, step));
            if (prior?.state === "sending" && !prior.object_id)
                throw new Error("An earlier request has an unknown outcome. Inspect Ads Manager; automatic retry is blocked.");
            const plan = { ...review.plan, creativeId: ids.creative ?? review.sourceCreative };
            if (step !== "creative")
                await checkCompleteAssets(config, plan, fetcher);
            let objectId = ids[step];
            if (!prior) {
                const request = step === "creative" ? { edge: "adcreatives", key: `${id}-creative`,
                    body: { name: `${review.sourceName} - existing post`, object_story_id: review.post } }
                    : postStepRequest(plan, step, ids);
                (await db.prepare("INSERT INTO post_launch_steps(job_id,step,request,state) VALUES ($1,$2,$3,'sending')").run(id, step, JSON.stringify(request)));
                if (step === "creative") {
                    const response = await fetcher(`https://graph.facebook.com/${config.version}/act_${postLaunchTarget}/adcreatives`, {
                        method: "POST", headers: { Authorization: `Bearer ${config.token}`, "Content-Type": "application/x-www-form-urlencoded",
                            "X-Client-Idempotent-Key": request.key }, body: new URLSearchParams(request.body),
                        cache: "no-store", redirect: "error", signal: AbortSignal.timeout(20000)
                    });
                    if (!response.ok)
                        throw await creationResponseError(response);
                    objectId = text(record(await providerJson(response, "Meta post creative creation")).id);
                    if (!/^\d+$/.test(objectId))
                        throw new Error("Meta did not return the created creative ID.");
                }
                else
                    objectId = await sendCompleteStep(config, postLaunchTarget, request, fetcher);
                (await db.prepare("UPDATE post_launch_steps SET object_id=$1,state='returned' WHERE job_id=$2 AND step=$3").run(objectId, id, step));
                ids[step] = objectId;
            }
            if (!objectId)
                throw new Error("A recorded step has no verifiable object ID.");
            if (step === "creative")
                await verifyImported(config, review, objectId, fetcher);
            else
                await verifyLaunchObject(config, review.plan, ids, step, "PAUSED", fetcher);
            (await db.prepare("UPDATE post_launch_steps SET state='confirmed' WHERE job_id=$1 AND step=$2").run(id, step));
        }
        await launchSnapshot(config, review, ids, { campaign: "PAUSED", adset: "PAUSED", ad: "PAUSED" }, fetcher);
        (await db.prepare("UPDATE post_launch_jobs SET state='paused',problem=NULL WHERE id=$1").run(id));
    }
    catch (issue) {
        (await db.prepare("UPDATE post_launch_jobs SET state='stopped',problem=$1 WHERE id=$2")
            .run("Creation stopped. Earlier objects may exist. Unknown-ID requests are blocked; known IDs are reread before continuation.", id));
        throw issue;
    }
    return (await loadPostJob(db, id));
}
function postStepRequest(plan: CompleteCampaign, step: CreationStep, ids: LaunchIds) {
    const request = completeStepRequest(plan, step, ids);
    if (step === "campaign")
        request.body.is_adset_budget_sharing_enabled = "false";
    if (step === "adset") {
        const targeting = record(JSON.parse(request.body.targeting ?? "null"));
        targeting.geo_locations = { countries: [plan.country], location_types: ["home", "recent"] };
        request.body.targeting = JSON.stringify(targeting);
        request.body.destination_type = "WEBSITE";
        request.body.bid_strategy = "LOWEST_COST_WITHOUT_CAP";
    }
    return request;
}
export function approvedPromotedObject(value: unknown) {
    const promoted = { ...record(value) };
    if (promoted.smart_pse_enabled === false)
        delete promoted.smart_pse_enabled;
    return promoted;
}
export function approvedTargeting(value: unknown) {
    const targeting = { ...record(value) };
    if (targeting.user_age_unknown === false)
        delete targeting.user_age_unknown;
    if (digest(targeting.targeting_relaxation_types ?? null) === digest({ lookalike: 0, custom_audience: 0 }))
        delete targeting.targeting_relaxation_types;
    const geo = { ...record(targeting.geo_locations) };
    if (digest(geo.location_types) === digest(["frequently_in", "home", "recent"]))
        geo.location_types = ["home", "recent"];
    targeting.geo_locations = geo;
    return targeting;
}
export async function verifyLaunchObject(config: CreationConfig, plan: CompleteCampaign, ids: LaunchIds, step: CreationStep, status: string, fetcher: typeof fetch) {
    const fields = step === "campaign"
        ? "id,account_id,name,status,objective,buying_type,special_ad_categories,daily_budget,lifetime_budget,is_adset_budget_sharing_enabled"
        : step === "adset" ? "id,account_id,name,status,campaign_id,daily_budget,lifetime_budget,start_time,end_time,billing_event,optimization_goal,promoted_object,targeting,bid_strategy,destination_type,attribution_spec"
            : "id,account_id,name,status,adset_id,creative{id},conversion_domain,tracking_specs";
    const objectId = ids[step];
    if (!objectId || !/^\d+$/.test(objectId))
        throw new Error("A confirmed object ID is missing.");
    const row = await get(config, objectId, fields, fetcher);
    if (row.id !== objectId || row.account_id !== plan.account || row.status !== status || row.name !== plan[step])
        throw new Error(`The ${step} identity, name or configured status changed.`);
    const expected = postStepRequest({ ...plan, creativeId: ids.creative ?? plan.creativeId }, step, ids).body;
    if (step === "campaign") {
        if (row.objective !== expected.objective || row.buying_type !== "AUCTION" || digest(row.special_ad_categories) !== digest([]) ||
            row.is_adset_budget_sharing_enabled !== false || Number(row.daily_budget ?? 0) !== 0 ||
            Number(row.lifetime_budget ?? 0) !== 0)
            throw new Error("The campaign settings differ from the approved ad-set-budget setup.");
    }
    else if (step === "adset") {
        if (row.campaign_id !== ids.campaign || String(row.daily_budget) !== expected.daily_budget || Number(row.lifetime_budget ?? 0) !== 0 ||
            Date.parse(text(row.start_time)) !== Date.parse(plan.start) || Date.parse(text(row.end_time)) !== Date.parse(plan.end) ||
            row.billing_event !== expected.billing_event || row.optimization_goal !== expected.optimization_goal ||
            row.destination_type !== expected.destination_type || row.bid_strategy !== expected.bid_strategy ||
            digest(approvedPromotedObject(row.promoted_object)) !== digest(JSON.parse(expected.promoted_object ?? "null")) ||
            digest(approvedTargeting(row.targeting)) !== digest(JSON.parse(expected.targeting ?? "null")))
            throw new Error("The ad-set budget, schedule, targeting or Purchase settings differ from approval.");
    }
    else if (row.adset_id !== ids.adset || record(row.creative).id !== ids.creative ||
        row.conversion_domain !== plan.conversionDomain)
        throw new Error("The ad creative, parent or conversion domain differs from approval.");
    return row;
}
async function exactChildren(config: CreationConfig, parent: string, edge: "adsets" | "ads", expected: string[], fetcher: typeof fetch) {
    const payload = await get(config, `${parent}/${edge}`, "id", fetcher);
    if (!Array.isArray(payload.data) || record(payload.paging ?? {}).next ||
        digest(list(payload.data).map(value => text(record(value).id)).sort()) !== digest([...expected].sort())) {
        throw new Error("Unexpected or incomplete child inventory. Activation is blocked.");
    }
}
export async function launchSnapshot(config: CreationConfig, review: PostReview, ids: LaunchIds, statuses: Record<CreationStep, string>, fetcher: typeof fetch = fetch, expectedAds?: string[]) {
    if (!ids.creative || !ids.campaign || !ids.adset || !ids.ad)
        throw new Error("All four confirmed object IDs are required.");
    const ads = expectedAds ?? [ids.ad];
    if (!ads.includes(ids.ad) || new Set(ads).size !== ads.length || ads.some(id => !/^\d+$/.test(id)) ||
        ads.length < 1 || ads.length > 3)
        throw new Error("Invalid reviewed ad inventory.");
    await verifyImported(config, review, ids.creative, fetcher);
    const objects: Record<string, unknown> = {};
    for (const step of ["campaign", "adset", "ad"] as const) {
        const row = await verifyLaunchObject(config, review.plan, ids, step, statuses[step], fetcher);
        objects[step] = { ...row, status: "PAUSED" };
    }
    await exactChildren(config, ids.campaign, "adsets", [ids.adset], fetcher);
    await exactChildren(config, ids.campaign, "ads", ads, fetcher);
    await exactChildren(config, ids.adset, "ads", ads, fetcher);
    const creative = await fetchCreativeReview(config, postLaunchTarget, ids.creative, fetcher);
    const pagePost = await fetchExistingPagePost(config, review.post, fetcher);
    if (digest(pagePost) !== review.postFingerprint)
        throw new Error("The Page post changed from the approved creation review.");
    return { objects, creativeFingerprint: creative.fingerprint, creativeName: creative.name, story: creative.story, variants: creative.assetFeed };
}
export async function reviewPostActivation(db: AdsLedger, config: CreationConfig, id: string, fetcher: typeof fetch = fetch) {
    const job = (await loadPostJob(db, id));
    if (job.state !== "paused")
        throw new Error("Only a completely verified paused job can be reviewed for activation.");
    validateCompleteCampaign(job.review.plan);
    const snapshot = await launchSnapshot(config, job.review, job.ids, { campaign: "PAUSED", adset: "PAUSED", ad: "PAUSED" }, fetcher);
    const hash = digest(snapshot);
    (await db.prepare("INSERT INTO post_launch_activation(job_id,snapshot,hash,reviewed_at,state) VALUES ($1,$2,$3,$4,'reviewed')\n    ON CONFLICT(job_id) DO UPDATE SET snapshot=excluded.snapshot,hash=excluded.hash,reviewed_at=excluded.reviewed_at\n    WHERE post_launch_activation.state='reviewed'").run(id, JSON.stringify(snapshot), hash, new Date().toISOString()));
    return { snapshot, hash };
}
export async function activatePostLaunch(db: AdsLedger, config: CreationConfig, id: string, approvedHash: string, fetcher: typeof fetch = fetch) {
    const job = (await loadPostJob(db, id));
    const approval = (await db.prepare("SELECT hash,reviewed_at,state FROM post_launch_activation WHERE job_id=$1").get(id));
    if (job.state !== "paused" || !approval || approval.state !== "reviewed" || approval.hash !== approvedHash ||
        typeof approval.reviewed_at !== "string" || Date.now() - Date.parse(approval.reviewed_at) > 600000)
        throw new Error("Activation review is missing, expired or already used.");
    validateCompleteCampaign(job.review.plan);
    await checkCreationAccess(config, postLaunchTarget, fetcher);
    if (digest(await launchSnapshot(config, job.review, job.ids, { campaign: "PAUSED", adset: "PAUSED", ad: "PAUSED" }, fetcher)) !== approvedHash) {
        throw new Error("Live settings changed after review. Review again before activation.");
    }
    await db.transaction(async () => {
        (await assertNoIncompleteExpansion(db, postLaunchTarget));
        if ((await db.prepare("UPDATE post_launch_activation SET state='sending' WHERE job_id=$1 AND hash=$2 AND state='reviewed'").run(id, approvedHash)).changes !== 1) {
            throw new Error("Activation is already claimed. Do not retry.");
        }
        if ((await db.prepare("UPDATE post_launch_jobs SET state='activating' WHERE id=$1 AND state='paused'").run(id)).changes !== 1)
            throw new Error("The job is no longer paused.");
    });
    const statuses = { campaign: "PAUSED", adset: "PAUSED", ad: "PAUSED" };
    try {
        for (const step of ["ad", "adset", "campaign"] as const) {
            if (digest(await launchSnapshot(config, job.review, job.ids, statuses, fetcher)) !== approvedHash)
                throw new Error("Settings changed during activation; later updates were blocked.");
            const objectId = job.ids[step];
            if (!objectId)
                throw new Error("Activation object ID is missing.");
            (await db.prepare("INSERT INTO post_launch_updates(job_id,step,object_id,state) VALUES ($1,$2,$3,'sending')").run(id, step, objectId));
            const response = await fetcher(`https://graph.facebook.com/${config.version}/${objectId}`, {
                method: "POST", headers: { Authorization: `Bearer ${config.token}`, "Content-Type": "application/x-www-form-urlencoded" },
                body: new URLSearchParams({ status: "ACTIVE" }), cache: "no-store", redirect: "error", signal: AbortSignal.timeout(20000)
            });
            if (record(await providerJson(response, "Meta activation")).success !== true)
                throw new Error("Meta did not confirm the status update.");
            statuses[step] = "ACTIVE";
            if (digest(await launchSnapshot(config, job.review, job.ids, statuses, fetcher)) !== approvedHash)
                throw new Error("The activated object could not be verified against approval.");
            (await db.prepare("UPDATE post_launch_updates SET state='confirmed' WHERE job_id=$1 AND step=$2").run(id, step));
        }
        (await db.prepare("UPDATE post_launch_activation SET state='confirmed' WHERE job_id=$1").run(id));
        (await db.prepare("UPDATE post_launch_jobs SET state='active',problem=NULL WHERE id=$1").run(id));
    }
    catch (issue) {
        (await db.prepare("UPDATE post_launch_jobs SET state='activation_uncertain',problem=$1 WHERE id=$2")
            .run("Activation stopped. Some objects may be active and spending may be possible. Inspect Ads Manager now; no automatic retries or rollback were sent.", id));
        throw issue;
    }
    return (await loadPostJob(db, id));
}
export async function reviewEditedAgeLaunch(db: AdsLedger, config: CreationConfig, id: string, fetcher: typeof fetch = fetch) {
    const job = (await loadPostJob(db, id));
    const original = (await db.prepare("SELECT snapshot FROM post_launch_activation WHERE job_id=$1").get(id));
    if (job.state !== "activation_uncertain" || typeof original?.snapshot !== "string" || job.review.plan.minAge !== 18) {
        throw new Error("This recovery supports only the interrupted 18-to-25 age edit.");
    }
    const plan = validateCompleteCampaign({ ...job.review.plan, minAge: 25 });
    const snapshot = await launchSnapshot(config, { ...job.review, plan }, job.ids, { campaign: "PAUSED", adset: "ACTIVE", ad: "ACTIVE" }, fetcher);
    const comparison = structuredClone(snapshot);
    const adset = record(comparison.objects.adset), targeting = record(adset.targeting);
    const before = record(JSON.parse(original.snapshot));
    const oldTargeting = record(record(record(before.objects).adset).targeting);
    targeting.age_min = oldTargeting.age_min;
    if (oldTargeting.targeting_relaxation_types === undefined &&
        digest(targeting.targeting_relaxation_types ?? null) === digest({ lookalike: 0, custom_audience: 0 }))
        delete targeting.targeting_relaxation_types;
    if (digest(comparison) !== digest(before))
        throw new Error("Settings other than the acknowledged age edit changed. Review them manually before resuming.");
    const hash = digest({ plan, snapshot });
    (await db.prepare("INSERT INTO post_launch_activation_revisions(job_id,plan,snapshot,hash,reviewed_at,state)\n    VALUES ($1,$2,$3,$4,$5,'reviewed') ON CONFLICT(job_id) DO UPDATE SET plan=excluded.plan,snapshot=excluded.snapshot,\n    hash=excluded.hash,reviewed_at=excluded.reviewed_at WHERE post_launch_activation_revisions.state='reviewed'")
        .run(id, JSON.stringify(plan), JSON.stringify(snapshot), hash, new Date().toISOString()));
    const revision = (await db.prepare("SELECT state,hash FROM post_launch_activation_revisions WHERE job_id=$1").get(id));
    if (revision?.state !== "reviewed" || revision.hash !== hash)
        throw new Error("This revised activation is already claimed.");
    return { plan, snapshot, hash };
}
export async function activateEditedAgeLaunch(db: AdsLedger, config: CreationConfig, id: string, approvedHash: string, fetcher: typeof fetch = fetch) {
    const job = (await loadPostJob(db, id));
    const revision = (await db.prepare("SELECT plan,snapshot,hash,state,reviewed_at FROM post_launch_activation_revisions WHERE job_id=$1").get(id));
    if (job.state !== "activation_uncertain" || !revision || typeof revision.plan !== "string" ||
        typeof revision.reviewed_at !== "string" || revision.state !== "reviewed" || revision.hash !== approvedHash ||
        Date.now() - Date.parse(revision.reviewed_at) > 600000)
        throw new Error("The revised approval is unavailable, expired or already used.");
    const plan = validateCompleteCampaign(JSON.parse(revision.plan) as CompleteCampaign);
    await checkCreationAccess(config, postLaunchTarget, fetcher);
    const current = await launchSnapshot(config, { ...job.review, plan }, job.ids, { campaign: "PAUSED", adset: "ACTIVE", ad: "ACTIVE" }, fetcher);
    if (digest({ plan, snapshot: current }) !== approvedHash)
        throw new Error("The revised settings changed after review.");
    const campaign = job.ids.campaign;
    if (!campaign)
        throw new Error("The paused campaign ID is missing.");
    await db.transaction(async () => {
        (await assertNoIncompleteExpansion(db, postLaunchTarget));
        if ((await db.prepare("UPDATE post_launch_activation_revisions SET state='sending' WHERE job_id=$1 AND hash=$2 AND state='reviewed'").run(id, approvedHash)).changes !== 1) {
            throw new Error("The revised activation was already claimed.");
        }
        if ((await db.prepare("UPDATE post_launch_jobs SET state='activating' WHERE id=$1 AND state='activation_uncertain'").run(id)).changes !== 1)
            throw new Error("The job is already claimed.");
        (await db.prepare("INSERT INTO post_launch_updates(job_id,step,object_id,state) VALUES ($1,'campaign',$2,'sending')").run(id, campaign));
        (await db.prepare("UPDATE post_launch_updates SET state='confirmed_by_readback' WHERE job_id=$1 AND step IN ('ad','adset')").run(id));
    });
    try {
        const response = await fetcher(`https://graph.facebook.com/${config.version}/${campaign}`, {
            method: "POST", headers: { Authorization: `Bearer ${config.token}`, "Content-Type": "application/x-www-form-urlencoded" },
            body: new URLSearchParams({ status: "ACTIVE" }), cache: "no-store", redirect: "error", signal: AbortSignal.timeout(20000)
        });
        if (record(await providerJson(response, "Meta revised campaign activation")).success !== true)
            throw new Error("Meta did not confirm campaign activation.");
        const final = await launchSnapshot(config, { ...job.review, plan }, job.ids, { campaign: "ACTIVE", adset: "ACTIVE", ad: "ACTIVE" }, fetcher);
        if (digest({ plan, snapshot: final }) !== approvedHash)
            throw new Error("Final settings differ from the revised approval.");
        (await db.prepare("UPDATE post_launch_updates SET state='confirmed' WHERE job_id=$1 AND step='campaign'").run(id));
        (await db.prepare("UPDATE post_launch_activation_revisions SET state='confirmed' WHERE job_id=$1").run(id));
        (await db.prepare("UPDATE post_launch_jobs SET state='active',problem=NULL WHERE id=$1").run(id));
    }
    catch (issue) {
        (await db.prepare("UPDATE post_launch_jobs SET state='activation_uncertain',problem=$1 WHERE id=$2")
            .run("The revised campaign activation is uncertain and spending may be possible. Do not retry; inspect Meta and the ledger.", id));
        throw issue;
    }
    return (await loadPostJob(db, id));
}
