import { test } from "node:test";
import assert from "node:assert/strict";
import { openTestLedger } from "../ads-workflow-database.mjs";
import { prepareCompleteLedger, recordCompleteJob } from "../../../src/ads/lib/complete-ledger.ts";
import { activateEditedAgeLaunch, activatePostLaunch, claimPostCreation, createCorrectedCampaign, createPostLaunch, digest, launchSnapshot, loadPostJob, postLaunchTarget, preparePostLedger, recoverPostCampaign, reviewCorrectedCampaign, reviewEditedAgeLaunch, reviewPostActivation, reviewPostLaunch, sourcePostFingerprint, storePostReview } from "../../../src/ads/lib/post-launch.ts";
import { fetchCreativeReview } from "../../../src/ads/lib/creative-review.ts";
import { creationResponseError } from "../../../src/ads/lib/complete-campaign.ts";
import { activateExpansion, createExpansion, loadExpansion, prepareExpansion, prepareExpansionLedger, reviewExpansionActivation } from "../../../src/ads/lib/post-expansion.ts";
const sourceAccount = "3802939053359868", sourceAd = "99", sourceCreative = "456", page = "77", post = "77_88";
const config = { token: "fixture-system-token", version: "v27.0" };
async function fixture() {
    const db = await openTestLedger(":memory:");
    (await prepareCompleteLedger(db));
    (await preparePostLedger(db));
    (await prepareExpansionLedger(db));
    const writes = [], rows = new Map();
    let extraChild = false, failCreate = "", failUpdate = "", changedPost = false, wrongPost = false;
    const pageContent = (id = post) => ({ id, message: changedPost ? "Changed" : "Original Page copy", updated_time: "2026-01-01",
        attachments: { data: [{ url: "https://poshakhfabrics.com/products/test", media_type: "video" }] } });
    const fetcher = async (input, init) => {
        const url = new URL(String(input)), path = url.pathname.replace("/v27.0/", "");
        if (init?.method === "POST") {
            writes.push(path);
            const body = Object.fromEntries(new URLSearchParams(String(init.body)));
            const edge = path.split("/")[1];
            if (edge) {
                if (edge === failCreate)
                    throw new TypeError("Connection lost after request");
                const base = edge === "adcreatives" ? 100 : edge === "campaigns" ? 200 : edge === "adsets" ? 300 : 400;
                const id = String(base + [...rows.keys()].filter(id => Number(id) >= base && Number(id) < base + 100).length);
                const row = { ...body, id, account_id: postLaunchTarget };
                for (const key of ["creative", "promoted_object", "targeting", "special_ad_categories"]) {
                    if (body[key])
                        row[key] = JSON.parse(body[key]);
                }
                if (edge === "campaigns")
                    row.is_adset_budget_sharing_enabled = body.is_adset_budget_sharing_enabled === "true";
                if (edge === "ads")
                    row.creative = { id: JSON.parse(body.creative ?? "null").creative_id };
                if (edge === "adcreatives")
                    row.effective_object_story_id = wrongPost ? "77_999" : body.object_story_id;
                rows.set(id, row);
                return Response.json({ id });
            }
            if (path === failUpdate)
                throw new TypeError("Connection lost during status update");
            const row = rows.get(path);
            assert.ok(row);
            row.status = body.status;
            return Response.json({ success: true });
        }
        if (path === "me/permissions")
            return Response.json({ data: [{ permission: "ads_management", status: "granted" }] });
        if (path.endsWith("/adspixels"))
            return Response.json({ data: [{ id: "123", name: "Purchase pixel" }] });
        if (path.endsWith("/promote_pages"))
            return Response.json({ data: [{ id: page, name: "Source Page" }] });
        if (path === `act_${postLaunchTarget}/campaigns`)
            return Response.json({ data: [] });
        if (path.startsWith("act_"))
            return Response.json({ id: path, account_status: 1, currency: "INR", timezone_name: "Asia/Kolkata" });
        if (path === page)
            return Response.json({ id: page, access_token: "fixture-page-token" });
        if ([post, "77_86", "77_87"].includes(path)) {
            assert.equal(new Headers(init?.headers).get("Authorization"), "Bearer fixture-page-token");
            return Response.json(pageContent(path));
        }
        if (path === sourceAd)
            return Response.json({ id: sourceAd, account_id: sourceAccount, name: "Pichwai video", creative: { id: sourceCreative },
                adset: { promoted_object: { pixel_id: "123", custom_event_type: "PURCHASE" }, campaign: { objective: "OUTCOME_SALES" } } });
        if (path === sourceCreative)
            return Response.json({ id: sourceCreative, account_id: sourceAccount, name: "Pichwai creative",
                effective_object_story_id: post, object_story_spec: { page_id: page, video_data: { video_id: "89",
                        call_to_action: { value: { link: "https://poshakhfabrics.com/products/test" } } } } });
        if (["98", "97"].includes(path))
            return Response.json({ id: path, account_id: sourceAccount,
                name: path === "98" ? "Blue video" : "Cami image", creative: { id: path === "98" ? "457" : "458" },
                adset: { promoted_object: { pixel_id: "123", custom_event_type: "PURCHASE" }, campaign: { objective: "OUTCOME_SALES" } } });
        if (["457", "458"].includes(path))
            return Response.json({ id: path, account_id: sourceAccount,
                name: path === "457" ? "Blue creative" : "Cami creative", effective_object_story_id: path === "457" ? "77_86" : "77_87",
                object_story_spec: { page_id: page, link_data: { link: "https://poshakhfabrics.com/products/test" } } });
        if (path.includes("/")) {
            const [parent, edge] = path.split("/");
            assert.ok(parent && ["200", "300"].includes(parent));
            const children = [...rows.values()].filter(row => edge === "adsets" ? row.campaign_id === parent
                : row.adset_id === (parent === "200" ? "300" : parent)).map(row => ({ id: row.id }));
            return Response.json({ data: [...children, ...(extraChild ? [{ id: "999" }] : [])] });
        }
        const row = rows.get(path);
        if (row)
            return Response.json(row);
        throw new Error(`Unexpected fixture request: ${path}`);
    };
    async function review() {
        const r = await reviewPostLaunch(config, sourceAccount, sourceAd, "5000", fetcher);
        (await storePostReview(db, r));
        return r;
    }
    return { db, rows, writes, fetcher, review, extra: () => { extraChild = true; }, changePost: () => { changedPost = true; },
        wrongPost: () => { wrongPost = true; }, failCreate: (edge) => { failCreate = edge; },
        failUpdate: (id) => { failUpdate = id; } };
}
test("cross-account review verifies exact post, Page, pixel and account without Meta writes or persisted credentials", async () => {
    const f = (await fixture());
    try {
        const review = await f.review();
        assert.equal(review.plan.account, postLaunchTarget);
        assert.equal(review.post, post);
        assert.match(review.story, /Original Page copy/);
        assert.equal(review.plan.budget, "5000");
        assert.equal(f.writes.length, 0);
        const stored = JSON.stringify((await loadPostJob(f.db, review.id)));
        assert.ok(!stored.includes("fixture-page-token") && !stored.includes("fixture-system-token"));
        await assert.rejects(reviewPostLaunch(config, postLaunchTarget, sourceAd, "5000", f.fetcher), /other approved/);
    }
    finally {
        (await f.db.close());
    }
});
async function activeFixture() {
    const f = (await fixture());
    const original = await f.review();
    await createPostLaunch(f.db, config, original.id, f.fetcher);
    const approval = await reviewPostActivation(f.db, config, original.id, f.fetcher);
    await activatePostLaunch(f.db, config, original.id, approval.hash, f.fetcher);
    return { ...f, original };
}
const expansionSources = [{ account: sourceAccount, ad: "98" }, { account: sourceAccount, ad: "97" }];
test("two-ad expansion preserves parent settings and original ad, then separately activates only additions", async () => {
    const f = await activeFixture();
    try {
        const baseline = JSON.stringify(["100", "200", "300", "400"].map(id => f.rows.get(id)));
        const before = f.writes.length;
        const expansion = await prepareExpansion(f.db, config, f.original.id, expansionSources, f.fetcher);
        assert.equal(f.writes.length, before);
        assert.equal(expansion.review.candidates.length, 2);
        assert.equal(expansion.review.candidates[0]?.plan.budget, "5000");
        const paused = await createExpansion(f.db, config, expansion.review.id, f.fetcher);
        assert.equal(paused.state, "paused");
        assert.deepEqual(f.writes.slice(before), [
            `act_${postLaunchTarget}/adcreatives`, `act_${postLaunchTarget}/ads`,
            `act_${postLaunchTarget}/adcreatives`, `act_${postLaunchTarget}/ads`
        ]);
        assert.deepEqual(paused.ids, [{ creative: "101", ad: "401" }, { creative: "102", ad: "402" }]);
        assert.equal(f.rows.get("401")?.status, "PAUSED");
        assert.equal(f.rows.get("402")?.status, "PAUSED");
        assert.equal(JSON.stringify(["100", "200", "300", "400"].map(id => f.rows.get(id))), baseline);
        const approval = await reviewExpansionActivation(f.db, config, expansion.review.id, f.fetcher);
        assert.equal((await activateExpansion(f.db, config, expansion.review.id, approval.hash, f.fetcher)).state, "active");
        assert.deepEqual(f.writes.slice(-2), ["401", "402"]);
        assert.equal(JSON.stringify(["100", "200", "300", "400"].map(id => f.rows.get(id))), baseline);
        const count = f.writes.length;
        await assert.rejects(activateExpansion(f.db, config, expansion.review.id, approval.hash, f.fetcher), /missing, expired or consumed/);
        await assert.rejects(prepareExpansion(f.db, config, f.original.id, expansionSources, f.fetcher), /already has an expansion/);
        await assert.rejects(createExpansion(f.db, config, expansion.review.id, f.fetcher), /running, complete/);
        assert.equal(f.writes.length, count);
        const stored = JSON.stringify((await loadExpansion(f.db, expansion.review.id)));
        assert.ok(!stored.includes("fixture-page-token") && !stored.includes("fixture-system-token"));
        // The original single-ad approval path remains strict and cannot silently accept extra ads.
        await assert.rejects(launchSnapshot(config, f.original, (await loadPostJob(f.db, f.original.id)).ids, { campaign: "ACTIVE", adset: "ACTIVE", ad: "ACTIVE" }, f.fetcher), /child inventory/);
    }
    finally {
        (await f.db.close());
    }
});
test("expansion rejects duplicate posts, missing sources and unexpected inventory before writing", async () => {
    const f = await activeFixture();
    try {
        const count = f.writes.length;
        await assert.rejects(prepareExpansion(f.db, config, f.original.id, expansionSources.slice(0, 1), f.fetcher), /exactly two/);
        await assert.rejects(prepareExpansion(f.db, config, f.original.id, [expansionSources[0], expansionSources[0]], f.fetcher), /exactly two/);
        await assert.rejects(prepareExpansion(f.db, config, f.original.id, [expansionSources[0], { account: sourceAccount, ad: sourceAd }], f.fetcher), /distinct posts/);
        f.extra();
        await assert.rejects(prepareExpansion(f.db, config, f.original.id, expansionSources, f.fetcher), /child inventory/);
        assert.equal(f.writes.length, count);
    }
    finally {
        (await f.db.close());
    }
});
test("expansion rechecks parent settings and candidate content before claiming any writes", async () => {
    const f = await activeFixture();
    try {
        const expansion = await prepareExpansion(f.db, config, f.original.id, expansionSources, f.fetcher);
        const count = f.writes.length;
        f.rows.get("300").daily_budget = "600000";
        await assert.rejects(createExpansion(f.db, config, expansion.review.id, f.fetcher), /budget, schedule/);
        f.rows.get("300").daily_budget = "500000";
        f.changePost();
        await assert.rejects(createExpansion(f.db, config, expansion.review.id, f.fetcher), /Page post changed/);
        assert.equal(f.writes.length, count);
    }
    finally {
        (await f.db.close());
    }
});
test("unknown addition creation outcome is durable and never resends", async () => {
    const f = await activeFixture();
    try {
        const expansion = await prepareExpansion(f.db, config, f.original.id, expansionSources, f.fetcher);
        f.failCreate("ads");
        await assert.rejects(createExpansion(f.db, config, expansion.review.id, f.fetcher), /Connection lost/);
        const stopped = (await loadExpansion(f.db, expansion.review.id));
        assert.equal(stopped.state, "stopped");
        assert.equal(stopped.blocked, true);
        assert.equal(stopped.ids[0]?.creative, "101");
        const count = f.writes.length;
        await assert.rejects(createExpansion(f.db, config, expansion.review.id, f.fetcher), /uncertain write/);
        await assert.rejects(prepareExpansion(f.db, config, f.original.id, expansionSources, f.fetcher), /already has an expansion/);
        const another = await f.review();
        (await assert.rejects(async () => (await recordCompleteJob(f.db, another.plan, new Date().toISOString())), /expansion.*incomplete/));
        (await assert.rejects(async () => (await claimPostCreation(f.db, (await loadPostJob(f.db, another.id)))), /expansion.*incomplete/));
        assert.equal(f.writes.length, count);
        assert.equal(f.rows.get("200")?.status, "ACTIVE");
        assert.equal(f.rows.get("400")?.status, "ACTIVE");
    }
    finally {
        (await f.db.close());
    }
});
test("expansion activation binds exact inventory, attribution and ten-minute single-use approval", async () => {
    const f = await activeFixture();
    try {
        const expansion = await prepareExpansion(f.db, config, f.original.id, expansionSources, f.fetcher);
        await createExpansion(f.db, config, expansion.review.id, f.fetcher);
        const approval = await reviewExpansionActivation(f.db, config, expansion.review.id, f.fetcher);
        const count = f.writes.length;
        (await f.db.prepare("UPDATE post_expansion_approvals SET reviewed_at=$1 WHERE job_id=$2")
            .run(new Date(Date.now() - 600001).toISOString(), expansion.review.id));
        await assert.rejects(activateExpansion(f.db, config, expansion.review.id, approval.hash, f.fetcher), /expired/);
        const fresh = await reviewExpansionActivation(f.db, config, expansion.review.id, f.fetcher);
        f.rows.get("300").attribution_spec = [{ event_type: "VIEW_THROUGH", window_days: 1 }];
        await assert.rejects(activateExpansion(f.db, config, expansion.review.id, fresh.hash, f.fetcher), /settings or content changed/);
        assert.equal(f.writes.length, count);
        delete f.rows.get("300").attribution_spec;
        f.extra();
        await assert.rejects(activateExpansion(f.db, config, expansion.review.id, fresh.hash, f.fetcher), /child inventory/);
        assert.equal(f.writes.length, count);
    }
    finally {
        (await f.db.close());
    }
});
test("interrupted addition activation blocks later writes and any automatic retry", async () => {
    const f = await activeFixture();
    try {
        const expansion = await prepareExpansion(f.db, config, f.original.id, expansionSources, f.fetcher);
        await createExpansion(f.db, config, expansion.review.id, f.fetcher);
        const approval = await reviewExpansionActivation(f.db, config, expansion.review.id, f.fetcher);
        f.failUpdate("401");
        const count = f.writes.length;
        await assert.rejects(activateExpansion(f.db, config, expansion.review.id, approval.hash, f.fetcher), /Connection lost/);
        assert.deepEqual(f.writes.slice(count), ["401"]);
        assert.equal((await loadExpansion(f.db, expansion.review.id)).state, "activation_uncertain");
        await assert.rejects(activateExpansion(f.db, config, expansion.review.id, approval.hash, f.fetcher), /consumed/);
        await assert.rejects(createExpansion(f.db, config, expansion.review.id, f.fetcher), /uncertain write/);
        assert.equal(f.writes.length, count + 1);
        assert.equal(f.rows.get("402")?.status, "PAUSED");
    }
    finally {
        (await f.db.close());
    }
});
test("concurrent expansion submissions claim one creation chain only", async () => {
    const f = await activeFixture();
    try {
        const expansion = await prepareExpansion(f.db, config, f.original.id, expansionSources, f.fetcher);
        const count = f.writes.length;
        const results = await Promise.allSettled([
            createExpansion(f.db, config, expansion.review.id, f.fetcher),
            createExpansion(f.db, config, expansion.review.id, f.fetcher)
        ]);
        assert.equal(results.filter(result => result.status === "fulfilled").length, 1);
        assert.equal(results.filter(result => result.status === "rejected").length, 1);
        assert.equal(f.writes.length, count + 4);
        assert.equal((await loadExpansion(f.db, expansion.review.id)).state, "paused");
    }
    finally {
        (await f.db.close());
    }
});
test("candidate reads expose safe rate-limit guidance and do not retry or disclose provider messages", async () => {
    let calls = 0;
    const fetcher = async () => {
        calls++;
        return Response.json({ error: { code: 80004, error_subcode: 2446079,
                message: "private-token-must-not-appear" } }, { status: 400 });
    };
    await assert.rejects(reviewPostLaunch(config, sourceAccount, "98", "5000", fetcher), error => error instanceof Error && /80004.*2446079/.test(error.message) && /rate limiting/.test(error.message) &&
        !error.message.includes("private-token"));
    assert.equal(calls, 1);
});
test("expansion preserves the separately approved age-25 revision and accepts unordered exact child sets", async () => {
    const f = await activeFixture();
    try {
        const plan = { ...f.original.plan, minAge: 25 };
        const targeting = f.rows.get("300").targeting;
        targeting.age_min = 25;
        (await f.db.prepare("INSERT INTO post_launch_activation_revisions(job_id,plan,snapshot,hash,reviewed_at,state)\n      VALUES ($1,$2,'{}','age25',$3,'confirmed')").run(f.original.id, JSON.stringify(plan), new Date().toISOString()));
        const unordered = async (input, init) => {
            const response = await f.fetcher(input, init);
            if (init?.method !== "POST" && /\/(ads|adsets)\?/.test(String(input))) {
                const payload = await response.json();
                return Response.json({ ...payload, data: payload.data.reverse() });
            }
            return response;
        };
        const expansion = await prepareExpansion(f.db, config, f.original.id, expansionSources, unordered);
        assert.ok(expansion.review.candidates.every(candidate => candidate.plan.minAge === 25));
        const paused = await createExpansion(f.db, config, expansion.review.id, unordered);
        assert.equal(paused.state, "paused");
        assert.equal(targeting.age_min, 25);
        assert.equal(f.rows.get("300")?.daily_budget, "500000");
    }
    finally {
        (await f.db.close());
    }
});
test("expired Meta token blocks expansion parent verification with safe reconnect guidance", async () => {
    const f = await activeFixture();
    try {
        const before = f.writes.length;
        const expired = async () => Response.json({
            error: { code: 190, error_subcode: 463, message: "private-token-must-not-appear" }
        }, { status: 401 });
        await assert.rejects(prepareExpansion(f.db, config, f.original.id, expansionSources, expired), error => error instanceof Error && /190.*463/.test(error.message) && /privately/.test(error.message) &&
            !error.message.includes("private-token"));
        assert.equal(f.writes.length, before);
    }
    finally {
        (await f.db.close());
    }
});
test("creates exact target post creative then three paused objects with durable IDs and separately activates parent last", async () => {
    const f = (await fixture());
    try {
        const review = await f.review();
        const job = await createPostLaunch(f.db, config, review.id, f.fetcher);
        assert.equal(job.state, "paused");
        assert.deepEqual(job.ids, { creative: "100", campaign: "200", adset: "300", ad: "400" });
        assert.deepEqual(f.writes.map(path => path.split("/").at(-1)), ["adcreatives", "campaigns", "adsets", "ads"]);
        for (const id of ["200", "300", "400"])
            assert.equal(f.rows.get(id)?.status, "PAUSED");
        const creativeRequest = (await f.db.prepare("SELECT request FROM post_launch_steps WHERE job_id=$1 AND step='creative'").get(review.id));
        assert.match(String(creativeRequest?.request), /object_story_id/);
        const approval = await reviewPostActivation(f.db, config, review.id, f.fetcher);
        assert.equal((await activatePostLaunch(f.db, config, review.id, approval.hash, f.fetcher)).state, "active");
        assert.deepEqual(f.writes.slice(-3), ["400", "300", "200"]);
        const count = f.writes.length;
        await assert.rejects(activatePostLaunch(f.db, config, review.id, approval.hash, f.fetcher), /missing, expired or already used/);
        assert.equal(f.writes.length, count);
    }
    finally {
        (await f.db.close());
    }
});
test("unknown creation outcome is durable and never blindly resent", async () => {
    const f = (await fixture());
    try {
        const review = await f.review();
        f.failCreate("adsets");
        await assert.rejects(createPostLaunch(f.db, config, review.id, f.fetcher), /Connection lost/);
        assert.equal((await loadPostJob(f.db, review.id)).state, "stopped");
        assert.equal((await loadPostJob(f.db, review.id)).blockedStep, "adset");
        const count = f.writes.length;
        await assert.rejects(createPostLaunch(f.db, config, review.id, f.fetcher), /unknown outcome/);
        assert.equal(f.writes.length, count);
        assert.equal(f.rows.get("200")?.status, "PAUSED");
    }
    finally {
        (await f.db.close());
    }
});
test("post edits and wrong imported identities block creation or continuation", async () => {
    const f = (await fixture());
    try {
        const review = await f.review();
        f.changePost();
        await assert.rejects(createPostLaunch(f.db, config, review.id, f.fetcher), /Page post changed/);
        assert.equal(f.writes.length, 0);
    }
    finally {
        (await f.db.close());
    }
    const g = (await fixture());
    try {
        const review = await g.review();
        g.wrongPost();
        await assert.rejects(createPostLaunch(g.db, config, review.id, g.fetcher), /exact Page post/);
        assert.equal(g.writes.length, 1);
        await assert.rejects(createPostLaunch(g.db, config, review.id, g.fetcher), /exact Page post/);
        assert.equal(g.writes.length, 1);
    }
    finally {
        (await g.db.close());
    }
});
test("activation rejects changed budgets, extra children, stale reviews and mismatched approval hashes without writes", async () => {
    for (const change of ["budget", "children", "stale", "hash", "post"]) {
        const f = (await fixture());
        try {
            const review = await f.review();
            await createPostLaunch(f.db, config, review.id, f.fetcher);
            const approval = await reviewPostActivation(f.db, config, review.id, f.fetcher);
            if (change === "budget")
                f.rows.get("300").daily_budget = "900000";
            if (change === "children")
                f.extra();
            if (change === "post")
                f.changePost();
            if (change === "stale")
                (await f.db.prepare("UPDATE post_launch_activation SET reviewed_at='2000-01-01' WHERE job_id=$1").run(review.id));
            const count = f.writes.length;
            await assert.rejects(activatePostLaunch(f.db, config, review.id, change === "hash" ? "bad" : approval.hash, f.fetcher));
            assert.equal(f.writes.length, count);
            assert.equal(f.rows.get("200")?.status, "PAUSED");
        }
        finally {
            (await f.db.close());
        }
    }
});
test("known Meta false defaults and frequent-location normalization are explicit while unknown targeting changes fail closed", async () => {
    const f = (await fixture());
    try {
        const review = await f.review();
        const job = await createPostLaunch(f.db, config, review.id, f.fetcher);
        const adset = f.rows.get("300");
        adset.promoted_object = { pixel_id: "123", custom_event_type: "PURCHASE", smart_pse_enabled: false };
        adset.targeting = { age_min: 18, age_max: 65, geo_locations: { countries: ["IN"], location_types: ["frequently_in", "home", "recent"] },
            targeting_automation: { advantage_audience: 0 }, user_age_unknown: false };
        const snapshot = await launchSnapshot(config, review, job.ids, { campaign: "PAUSED", adset: "PAUSED", ad: "PAUSED" }, f.fetcher);
        assert.match(JSON.stringify(snapshot), /frequently_in/);
        adset.targeting = Object.assign({}, adset.targeting, { user_age_unknown: true });
        await assert.rejects(launchSnapshot(config, review, job.ids, { campaign: "PAUSED", adset: "PAUSED", ad: "PAUSED" }, f.fetcher), /differ from approval/);
    }
    finally {
        (await f.db.close());
    }
});
test("uncertain activation is blocked from retry and leaves campaign paused when a child update fails", async () => {
    const f = (await fixture());
    try {
        const review = await f.review();
        await createPostLaunch(f.db, config, review.id, f.fetcher);
        const approval = await reviewPostActivation(f.db, config, review.id, f.fetcher);
        f.failUpdate("300");
        await assert.rejects(activatePostLaunch(f.db, config, review.id, approval.hash, f.fetcher), /Connection lost/);
        assert.equal((await loadPostJob(f.db, review.id)).state, "activation_uncertain");
        assert.equal(f.rows.get("200")?.status, "PAUSED");
        assert.equal(f.rows.get("400")?.status, "ACTIVE");
        const count = f.writes.length;
        await assert.rejects(activatePostLaunch(f.db, config, review.id, approval.hash, f.fetcher));
        assert.equal(f.writes.length, count);
    }
    finally {
        (await f.db.close());
    }
});
test("durable claims block concurrent sends and conflicts with existing complete creation", async () => {
    const f = (await fixture());
    try {
        const review = await f.review(), second = await f.review();
        (await claimPostCreation(f.db, (await loadPostJob(f.db, review.id))));
        (await assert.rejects(async () => (await claimPostCreation(f.db, (await loadPostJob(f.db, review.id)))), /already running/));
        (await assert.rejects(async () => (await claimPostCreation(f.db, (await loadPostJob(f.db, second.id)))), /incomplete/));
        (await assert.rejects(async () => (await recordCompleteJob(f.db, { ...second.plan, requestId: second.id }, new Date().toISOString())), /post launch.*incomplete/));
    }
    finally {
        (await f.db.close());
    }
});
test("existing-post creative review uses authorized ephemeral Page token and includes reviewable content", async () => {
    const f = (await fixture());
    try {
        f.rows.set("100", { id: "100", account_id: postLaunchTarget, name: "Imported Pichwai", effective_object_story_id: post });
        const creative = await fetchCreativeReview(config, postLaunchTarget, "100", f.fetcher);
        assert.match(creative.story, /Original Page copy/);
        assert.doesNotMatch(JSON.stringify(creative), /fixture-page-token/);
        assert.equal(digest({ b: 2, a: 1 }), digest({ a: 1, b: 2 }));
        await assert.rejects(launchSnapshot(config, (await f.review()), {}, { campaign: "PAUSED", adset: "PAUSED", ad: "PAUSED" }, f.fetcher), /four confirmed/);
    }
    finally {
        (await f.db.close());
    }
});
test("source-post fingerprint ignores rotating video thumbnail URL only with stable video and image-hash identity", () => {
    const creative = { id: "1", account: sourceAccount, name: "Video", title: "", body: "", fingerprint: "unused",
        thumbnail: null, assetFeed: null, story: JSON.stringify({ video_data: { video_id: "88",
                image_hash: "a".repeat(32), image_url: "https://images.fbcdn.net/a?expires=1",
                call_to_action: { value: { link: "https://poshakhfabrics.com/products/test" } } } }) };
    const alternate = { ...creative, story: creative.story.replace("expires=1", "expires=2") };
    assert.equal(sourcePostFingerprint(creative), sourcePostFingerprint(alternate));
    assert.notEqual(sourcePostFingerprint(creative), sourcePostFingerprint({ ...creative, body: "Changed copy" }));
    assert.notEqual(sourcePostFingerprint(creative), sourcePostFingerprint({ ...creative, story: creative.story.replace("/products/test", "/products/other") }));
    const noHash = { ...creative, story: creative.story.replace("a".repeat(32), "unsupported") };
    assert.notEqual(sourcePostFingerprint(noHash), sourcePostFingerprint({ ...noHash, story: noHash.story.replace("expires=1", "expires=2") }));
});
test("one-time legacy campaign recovery sends only the identical stored body and idempotency key and records safe error codes", async () => {
    const f = (await fixture());
    try {
        const review = await f.review();
        f.failCreate("campaigns");
        await assert.rejects(createPostLaunch(f.db, config, review.id, f.fetcher));
        const row = (await f.db.prepare("SELECT request FROM post_launch_steps WHERE job_id=$1 AND step='campaign'").get(review.id));
        const original = JSON.parse(String(row?.request));
        delete original.body.is_adset_budget_sharing_enabled;
        (await f.db.prepare("UPDATE post_launch_steps SET request=$1 WHERE job_id=$2 AND step='campaign'").run(JSON.stringify(original), review.id));
        let recoveryWrites = 0;
        const recoverer = async (input, init) => {
            if (init?.method === "POST") {
                recoveryWrites++;
                assert.equal(new Headers(init.headers).get("X-Client-Idempotent-Key"), original.key);
                assert.deepEqual(Object.fromEntries(new URLSearchParams(String(init.body))), original.body);
                return Response.json({ error: { code: 100, error_subcode: 123,
                        message: "is_adset_budget_sharing_enabled is required. private provider details" } }, { status: 400 });
            }
            return f.fetcher(input, init);
        };
        const result = await recoverPostCampaign(f.db, config, review.id, recoverer);
        assert.deepEqual(result, { status: "rejected", http: 400, code: 100, subcode: 123, sharingRequired: true });
        await assert.rejects(recoverPostCampaign(f.db, config, review.id, recoverer));
        assert.equal(recoveryWrites, 1);
        assert.equal((await loadPostJob(f.db, review.id)).blockedStep, "campaign");
        assert.doesNotMatch(JSON.stringify((await loadPostJob(f.db, review.id))), /private provider details/);
        const correction = await reviewCorrectedCampaign(f.db, config, review.id, f.fetcher);
        assert.equal(correction.request.body.is_adset_budget_sharing_enabled, "false");
        assert.equal(correction.request.key, `${review.id}-campaign-r2`);
        const audit = (await f.db.prepare("SELECT original_request FROM post_launch_campaign_revisions WHERE job_id=$1").get(review.id));
        assert.deepEqual(JSON.parse(String(audit?.original_request)), original);
        f.failCreate("");
        const completed = await createCorrectedCampaign(f.db, config, review.id, correction.hash, f.fetcher);
        assert.equal(completed.state, "paused");
        assert.equal(completed.blockedStep, null);
        await assert.rejects(createCorrectedCampaign(f.db, config, review.id, correction.hash, f.fetcher));
    }
    finally {
        (await f.db.close());
    }
});
test("acknowledged age edit requires a new snapshot and activates only the still-paused campaign without repeating child updates", async () => {
    const f = (await fixture());
    try {
        const review = await f.review();
        await createPostLaunch(f.db, config, review.id, f.fetcher);
        const original = await reviewPostActivation(f.db, config, review.id, f.fetcher);
        const edited = async (input, init) => {
            const response = await f.fetcher(input, init);
            if (init?.method === "POST" && new URL(String(input)).pathname.endsWith("/300")) {
                const adset = f.rows.get("300");
                adset.targeting = Object.assign({}, adset.targeting, { age_min: 25,
                    targeting_relaxation_types: { lookalike: 0, custom_audience: 0 } });
            }
            return response;
        };
        await assert.rejects(activatePostLaunch(f.db, config, review.id, original.hash, edited), /differ from approval/);
        assert.equal(f.rows.get("200")?.status, "PAUSED");
        const fresh = await reviewEditedAgeLaunch(f.db, config, review.id, f.fetcher);
        assert.equal(fresh.plan.minAge, 25);
        assert.equal((await loadPostJob(f.db, review.id)).review.plan.minAge, 18);
        assert.equal((await loadPostJob(f.db, review.id)).activationPlan?.minAge, 25);
        await assert.rejects(activateEditedAgeLaunch(f.db, config, review.id, original.hash, f.fetcher), /unavailable/);
        const before = f.writes.length;
        const active = await activateEditedAgeLaunch(f.db, config, review.id, fresh.hash, f.fetcher);
        assert.equal(active.state, "active");
        assert.deepEqual(f.writes.slice(before), ["200"]);
        assert.equal(active.activationPlan?.minAge, 25);
        await assert.rejects(activateEditedAgeLaunch(f.db, config, review.id, fresh.hash, f.fetcher));
    }
    finally {
        (await f.db.close());
    }
});
test("creation diagnostics expose only safe numeric codes, not provider payloads", async () => {
    const error = await creationResponseError(Response.json({ error: {
            code: 100, error_subcode: 4834011, message: "private token and provider details"
        }
    }, { status: 400 }));
    assert.match(error.message, /HTTP 400, Meta code 100 \/ 4834011/);
    assert.doesNotMatch(error.message, /private token|provider details/);
});
