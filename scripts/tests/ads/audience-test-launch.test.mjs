import { test } from "node:test";
import assert from "node:assert/strict";
import { openTestLedger } from "../ads-workflow-database.mjs";
import { initialLabPlan, independentLabPlan } from "../../../src/ads/lib/audience-lab.ts";
import { prepareCompleteLedger, recordCompleteJob } from "../../../src/ads/lib/complete-ledger.ts";
import { preparePostLedger, claimPostCreation } from "../../../src/ads/lib/post-launch.ts";
import { assertAudienceTestCreationAllowed, audienceTestSnapshot, createPausedAudienceTest, loadAudienceTestJob, prepareAudienceTestLedger, reconcileAudienceTestObject, reviewAudienceTest, reviewAudienceTestActivation, storeAudienceTestReview, refreshAudienceTestCreationReview, stopInterruptedAudienceTest, testStepRequest } from "../../../src/ads/lib/audience-test-launch.ts";
const account = initialLabPlan.account, config = { token: "fixture-private-token", version: "v27.0" };
function input() {
    const plan = independentLabPlan(structuredClone(initialLabPlan));
    plan.activeBatchKeys = ["cell-1", "cell-2"];
    plan.cells[1].interests = [{ id: "42", name: "Handloom", type: "interests" }];
    const start = new Date(Date.now() + 2 * 86400000).toISOString().slice(0, 16) + ":00+05:30";
    const end = new Date(Date.parse(start) + 7 * 86400000 + 19800000).toISOString().slice(0, 16) + ":00+05:30";
    return { plan, campaign: "Controlled test", start, end, pixel: "123", creativeIds: ["501", "502", "503"] };
}
async function fixture() {
    const db = await openTestLedger(":memory:");
    (await prepareCompleteLedger(db));
    (await preparePostLedger(db));
    (await prepareAudienceTestLedger(db));
    const writes = [];
    const rows = new Map();
    let loseAt = -1, failRead = "", changedCreative = false, wrongAccount = false, extraInventory = false, missingSignal = false;
    let wrongPage = false, wrongPixel = false, paginated = false;
    let differentDestination = false;
    const fetcher = async (target, init) => {
        const url = new URL(String(target)), path = url.pathname.replace("/v27.0/", "");
        if (init?.method === "POST") {
            const body = Object.fromEntries(new URLSearchParams(String(init.body)));
            writes.push({ path, body, key: new Headers(init.headers).get("X-Client-Idempotent-Key") });
            assert.equal(body.status, "PAUSED", "fixture must never see ACTIVE writes");
            const id = String(1000 + writes.length), edge = path.split("/")[1];
            assert.ok(["campaigns", "adsets", "ads"].includes(edge));
            const row = { ...body, id, account_id: account };
            for (const key of ["special_ad_categories", "targeting", "promoted_object", "attribution_spec"]) {
                if (body[key])
                    row[key] = JSON.parse(body[key]);
            }
            if (edge === "campaigns")
                row.is_adset_budget_sharing_enabled = body.is_adset_budget_sharing_enabled === "true";
            if (edge === "adsets") {
                row.value_rules_applied = body.value_rules_applied === "true";
                row.is_dynamic_creative = body.is_dynamic_creative === "true";
            }
            if (edge === "ads")
                row.creative = { id: JSON.parse(body.creative).creative_id };
            rows.set(id, row);
            if (writes.length === loseAt)
                throw new TypeError("Connection lost after Meta committed");
            return Response.json({ id });
        }
        if (path === "me/permissions")
            return Response.json({ data: [{ permission: "ads_management", status: "granted" }] });
        if (path.endsWith("/adspixels"))
            return Response.json({ data: wrongPixel ? [] : [{ id: "123" }] });
        if (path.endsWith("/promote_pages"))
            return Response.json({ data: wrongPage ? [] : [{ id: "77" }] });
        if (path.endsWith("/targetingsearch"))
            return Response.json({ data: missingSignal ? [] : [{ id: "42", name: "Handloom" }] });
        if (path === `act_${account}`)
            return Response.json({
                id: path, account_status: 1, currency: "INR", timezone_name: "Asia/Kolkata"
            });
        if (["501", "502", "503"].includes(path))
            return Response.json({
                id: path, account_id: wrongAccount ? "999" : account, name: "Owned product creative", title: "Original creative",
                body: changedCreative ? "Changed after review" : "Original Poshakh copy",
                object_story_spec: { page_id: "77", link_data: { link: `https://poshakhfabrics.com/products/${differentDestination && path === "502" ? "other" : "test"}` } }
            });
        if (path.includes("/")) {
            const [parent, edge] = path.split("/");
            const sets = [...rows.values()].filter(row => row.campaign_id === parent).map(row => row.id);
            const children = [...rows.values()].filter(row => edge === "adsets" ? row.campaign_id === parent
                : row.adset_id === parent || sets.includes(row.adset_id)).map(row => ({ id: row.id }));
            return Response.json({ data: [...children, ...(extraInventory ? [{ id: "99999" }] : [])],
                ...(paginated ? { paging: { next: "https://graph.facebook.com/next" } } : {}) });
        }
        if (path === failRead)
            throw new TypeError("Temporary read failure");
        const row = rows.get(path);
        if (row)
            return Response.json(row);
        throw new Error(`Unexpected fixture request: ${path}`);
    };
    async function review(value = input(), now) {
        const review = await reviewAudienceTest(config, value, fetcher, now);
        (await storeAudienceTestReview(db, review));
        return review;
    }
    return { db, rows, writes, fetcher, review, lose: (n) => { loseAt = n; }, failRead: (id) => { failRead = id; },
        changeCreative: () => { changedCreative = true; }, wrongAccount: () => { wrongAccount = true; },
        extra: () => { extraInventory = true; }, missingSignal: () => { missingSignal = true; },
        wrongPage: () => { wrongPage = true; }, wrongPixel: () => { wrongPixel = true; }, paginate: () => { paginated = true; },
        differentDestination: () => { differentDestination = true; } };
}
test("review freezes exact selected cells, assets, schedule and integer-paise allocation without Meta writes", async () => {
    const f = (await fixture());
    try {
        const source = input();
        source.plan.daily = "5000.09";
        const review = await f.review(source);
        assert.equal(review.steps.filter(step => step.kind === "adset").length, 2);
        assert.equal(review.steps.filter(step => step.kind === "ad").length, 6);
        assert.equal(review.perCellDaily, "2500.04");
        assert.equal(Math.round(review.totalDaily * 100), 500008);
        assert.equal(f.writes.length, 0);
        assert.ok(review.campaign.endsWith(review.id));
        source.plan.daily = "9999";
        assert.equal((await loadAudienceTestJob(f.db, review.id)).review.plan.daily, "5000.09");
        assert.ok(!JSON.stringify((await loadAudienceTestJob(f.db, review.id))).includes(config.token));
    }
    finally {
        (await f.db.close());
    }
});
test("paused writes require both independent enabled gates and exact explicit confirmation", () => {
    for (const env of [{}, { ADS_COMPLETE_CREATION_ENABLED: "true" }, { ADS_AUDIENCE_TEST_CREATION_ENABLED: "true" },
        { ADS_COMPLETE_CREATION_ENABLED: "true", ADS_AUDIENCE_TEST_CREATION_ENABLED: "TRUE" }]) {
        assert.throws(() => assertAudienceTestCreationAllowed(env, "yes"), /disabled/);
    }
    const enabled = { ADS_COMPLETE_CREATION_ENABLED: "true", ADS_AUDIENCE_TEST_CREATION_ENABLED: "true" };
    for (const confirmation of [null, "", true, "true", "YES"])
        assert.throws(() => assertAudienceTestCreationAllowed(enabled, confirmation), /Approve/);
    assert.doesNotThrow(() => assertAudienceTestCreationAllowed(enabled, "yes"));
});
test("complete staged creation persists unique requests and verifies every object PAUSED, followed by separate read-only activation review", async () => {
    const f = (await fixture());
    try {
        const review = await f.review(), job = await createPausedAudienceTest(f.db, config, review.id, review.hash, f.fetcher);
        assert.equal(job.state, "paused");
        assert.equal(job.objects.length, 9);
        assert.ok(job.objects.every(object => object.state === "confirmed"));
        assert.equal(new Set(f.writes.map(write => write.key)).size, 9);
        const sets = f.writes.filter(write => write.path.endsWith("/adsets"));
        assert.ok(sets.every(set => set.body.daily_budget === "250000"));
        assert.deepEqual(JSON.parse(sets[0].body.attribution_spec), [{ event_type: "CLICK_THROUGH", window_days: 7 }]);
        assert.deepEqual(JSON.parse(sets[1].body.targeting).flexible_spec, [{ interests: [{ id: "42", name: "Handloom" }] }]);
        const count = f.writes.length, activation = await reviewAudienceTestActivation(f.db, config, review.id, f.fetcher);
        assert.match(activation.hash, /^[a-f0-9]{64}$/);
        assert.equal(f.writes.length, count);
        assert.ok([...f.rows.values()].every(row => row.status === "PAUSED"));
        assert.ok(Number((await f.db.prepare("SELECT COUNT(*) AS n FROM audience_test_audit").get())?.n) >= 20);
        await assert.rejects(createPausedAudienceTest(f.db, config, review.id, review.hash, f.fetcher), /not eligible/);
        assert.equal(f.writes.length, count);
    }
    finally {
        (await f.db.close());
    }
});
test("the full ten-cell batch creates exactly one campaign, ten ad sets and thirty paused ads within the reviewed total", async () => {
    const f = (await fixture());
    try {
        const data = input();
        data.plan.activeBatchKeys = data.plan.cells.map(cell => cell.key);
        for (const cell of data.plan.cells)
            if (cell.themeId !== "broad") {
                cell.interests = [{ id: "42", name: "Handloom", type: "interests" }];
            }
        const review = await f.review(data);
        const job = await createPausedAudienceTest(f.db, config, review.id, review.hash, f.fetcher);
        assert.equal(job.state, "paused");
        assert.equal(job.objects.length, 41);
        const sets = f.writes.filter(write => write.path.endsWith("/adsets"));
        assert.equal(sets.length, 10);
        assert.equal(new Set(sets.map(set => set.body.name)).size, 10);
        assert.equal(sets.reduce((sum, set) => sum + Number(set.body.daily_budget), 0), 500000);
        assert.equal(f.writes.filter(write => write.path.endsWith("/ads")).length, 30);
        const activation = await reviewAudienceTestActivation(f.db, config, review.id, f.fetcher);
        assert.ok(activation.hash);
        assert.equal(f.writes.length, 41);
    }
    finally {
        (await f.db.close());
    }
});
test("unknown outcomes stop descendants and retries; exact ID reconciliation resumes without duplicates", async () => {
    const f = (await fixture());
    try {
        const review = await f.review();
        f.lose(3);
        await assert.rejects(createPausedAudienceTest(f.db, config, review.id, review.hash, f.fetcher), /Connection lost/);
        let job = (await loadAudienceTestJob(f.db, review.id));
        assert.equal(job.state, "stopped");
        assert.equal(job.objects[2].id, null);
        assert.equal(f.writes.length, 3);
        await assert.rejects(createPausedAudienceTest(f.db, config, review.id, review.hash, f.fetcher), /unknown outcome/);
        assert.equal(f.writes.length, 3);
        await assert.rejects(reconcileAudienceTestObject(f.db, config, review.id, job.objects[2].key, "1001", f.fetcher), /differs/);
        job = await reconcileAudienceTestObject(f.db, config, review.id, job.objects[2].key, "1003", f.fetcher);
        assert.equal(job.objects[2].state, "confirmed");
        job = await createPausedAudienceTest(f.db, config, review.id, review.hash, f.fetcher);
        assert.equal(job.state, "paused");
        assert.equal(f.writes.length, 9);
        assert.equal(f.rows.size, 9);
    }
    finally {
        (await f.db.close());
    }
});
test("known returned IDs survive read failures and are verified before continuation, not recreated", async () => {
    const f = (await fixture());
    try {
        const review = await f.review();
        f.failRead("1002");
        await assert.rejects(createPausedAudienceTest(f.db, config, review.id, review.hash, f.fetcher), /read failure/);
        const job = (await loadAudienceTestJob(f.db, review.id));
        assert.equal(job.objects[1].id, "1002");
        assert.equal(job.objects[1].state, "returned");
        f.failRead("");
        const done = await createPausedAudienceTest(f.db, config, review.id, review.hash, f.fetcher);
        assert.equal(done.state, "paused");
        assert.equal(f.writes.length, 9);
    }
    finally {
        (await f.db.close());
    }
});
test("same-job and same-account concurrent submissions claim only one creation", async () => {
    for (const sameJob of [true, false]) {
        const f = (await fixture());
        try {
            const a = await f.review(), b = sameJob ? a : await f.review();
            const result = await Promise.allSettled([
                createPausedAudienceTest(f.db, config, a.id, a.hash, f.fetcher),
                createPausedAudienceTest(f.db, config, b.id, b.hash, f.fetcher)
            ]);
            assert.equal(result.filter(item => item.status === "fulfilled").length, 1);
            assert.equal(result.filter(item => item.status === "rejected").length, 1);
            assert.equal(f.writes.length, 9);
        }
        finally {
            (await f.db.close());
        }
    }
});
test("stale or modified approvals and changed creatives/signals cannot write", async () => {
    const cases = ["stale", "hash", "creative", "signal"];
    for (const kind of cases) {
        const f = (await fixture());
        try {
            const review = await f.review(input(), kind === "stale" ? new Date(Date.now() - 2 * 86400000) : undefined);
            if (kind === "creative")
                f.changeCreative();
            if (kind === "signal")
                f.missingSignal();
            await assert.rejects(createPausedAudienceTest(f.db, config, review.id, kind === "hash" ? "bad" : review.hash, f.fetcher));
            assert.equal(f.writes.length, 0);
        }
        finally {
            (await f.db.close());
        }
    }
});
test("wrong account, missing pixel/Page and unsupported targeting/value-rule designs block reviews", async () => {
    for (const scenario of ["account", "pixel", "page", "value-rule", "demographic", "unresolved", "schedule"]) {
        const f = (await fixture());
        try {
            const data = input();
            if (scenario === "account")
                f.wrongAccount();
            if (scenario === "pixel")
                f.wrongPixel();
            if (scenario === "page")
                f.wrongPage();
            if (scenario === "value-rule")
                data.plan.testVariable = "value-rule";
            if (scenario === "demographic")
                data.plan.cells[1].interests[0].type = "work_positions";
            if (scenario === "unresolved")
                data.plan.cells[1].interests = [];
            if (scenario === "schedule")
                data.end = data.start;
            await assert.rejects(f.review(data));
            assert.equal(f.writes.length, 0);
        }
        finally {
            (await f.db.close());
        }
    }
});
test("fresh activation review rejects changed settings, extra or paginated inventory and elapsed dates", async () => {
    for (const scenario of ["budget", "status", "targeting", "value-rule", "rules-applied", "creative", "extra", "paging", "dates"]) {
        const f = (await fixture());
        try {
            const review = await f.review();
            const job = await createPausedAudienceTest(f.db, config, review.id, review.hash, f.fetcher);
            const set = f.rows.get(job.objects.find(object => object.kind === "adset").id);
            if (scenario === "budget")
                set.daily_budget = "999";
            if (scenario === "status")
                set.status = "ACTIVE";
            if (scenario === "targeting")
                set.targeting = { geo_locations: { countries: ["US"] } };
            if (scenario === "value-rule")
                set.value_rule_set_id = "777";
            if (scenario === "rules-applied")
                set.value_rules_applied = true;
            if (scenario === "creative")
                f.changeCreative();
            if (scenario === "extra")
                f.extra();
            if (scenario === "paging")
                f.paginate();
            await assert.rejects(reviewAudienceTestActivation(f.db, config, review.id, f.fetcher, scenario === "dates" ? new Date(Date.parse(review.end) + 1) : undefined));
            assert.equal(f.writes.length, 9);
        }
        finally {
            (await f.db.close());
        }
    }
});
test("creative tests map notes to actual distinct creatives; age/audience tests retain the same three assets", async () => {
    const f = (await fixture());
    try {
        const data = input();
        data.plan.testVariable = "creative";
        const first = data.plan.cells[0], second = data.plan.cells[1];
        second.themeId = first.themeId;
        second.interests = [];
        second.creative = data.plan.creatives[1];
        const review = await f.review(data);
        const ads = review.steps.filter(step => step.kind === "ad");
        assert.deepEqual(ads.map(step => step.creative), ["501", "502"]);
        assert.equal(review.steps.length, 5);
        assert.throws(() => testStepRequest(review, ads[0], {}), /confirmed campaign/);
        f.differentDestination();
        await assert.rejects(f.review(data), /exact product/);
    }
    finally {
        (await f.db.close());
    }
});
test("expired creation reviews refresh read-only against unchanged settings, replace old approval and preserve the original audit", async () => {
    const f = (await fixture());
    try {
        const review = await f.review(input(), new Date(Date.now() - 2 * 86400000));
        await assert.rejects(createPausedAudienceTest(f.db, config, review.id, review.hash, f.fetcher), /expired/);
        const fresh = await refreshAudienceTestCreationReview(f.db, config, review.id, f.fetcher);
        assert.equal(f.writes.length, 0);
        assert.notEqual(fresh.creationHash, review.hash);
        assert.equal(fresh.review.hash, review.hash);
        assert.equal(fresh.review.reviewedAt, review.reviewedAt);
        await assert.rejects(createPausedAudienceTest(f.db, config, review.id, review.hash, f.fetcher), /not eligible/);
        const created = await createPausedAudienceTest(f.db, config, review.id, fresh.creationHash, f.fetcher);
        assert.equal(created.state, "paused");
        await assert.rejects(refreshAudienceTestCreationReview(f.db, config, review.id, f.fetcher), /idle review/);
    }
    finally {
        (await f.db.close());
    }
});
test("refresh cannot bypass uncertain outcomes or silently approve changed creatives", async () => {
    const f = (await fixture());
    try {
        const review = await f.review();
        f.lose(1);
        await assert.rejects(createPausedAudienceTest(f.db, config, review.id, review.hash, f.fetcher));
        await assert.rejects(refreshAudienceTestCreationReview(f.db, config, review.id, f.fetcher), /unknown object/);
        await reconcileAudienceTestObject(f.db, config, review.id, "campaign", "1001", f.fetcher);
        f.changeCreative();
        await assert.rejects(refreshAudienceTestCreationReview(f.db, config, review.id, f.fetcher), /changed/);
        assert.equal(f.writes.length, 1);
    }
    finally {
        (await f.db.close());
    }
});
test("incomplete audience tests block existing complete/post launch flows and vice versa", async () => {
    const f = (await fixture());
    try {
        const review = await f.review();
        f.lose(1);
        await assert.rejects(createPausedAudienceTest(f.db, config, review.id, review.hash, f.fetcher));
        const plan = { requestId: "12345678-1234-4234-8234-123456789abc", account, campaign: "Other", adset: "Other",
            ad: "Other", budget: "500", start: review.start, end: review.end, pixelId: review.pixel,
            creativeId: "501", conversionDomain: review.domain, audience: "manual", country: "IN",
            minAge: 25, maxAge: 54, gender: "all" };
        (await assert.rejects(async () => (await recordCompleteJob(f.db, plan, new Date().toISOString())), /audience test/));
        const job = { review: { id: plan.requestId, plan, createdAt: new Date().toISOString(),
                sourceAccount: "3802939053359868", sourceAd: "99", sourceName: "Original", sourceCreative: "501",
                fingerprint: "", post: "77_88", postFingerprint: "", page: "77", pageName: "Page", pixelName: "Pixel",
                creativeName: "Creative", story: "{}", variants: null },
            state: "reviewed", ids: {}, problem: null, blockedStep: null };
        (await assert.rejects(async () => (await claimPostCreation(f.db, job)), /audience test/));
        const other = await f.review();
        await assert.rejects(createPausedAudienceTest(f.db, config, other.id, other.hash, f.fetcher), /audience test/);
        assert.equal(f.writes.length, 1);
    }
    finally {
        (await f.db.close());
    }
});
test("process-interruption recovery refuses a recent worker and never resends an unknown request", async () => {
    const f = (await fixture());
    try {
        const review = await f.review();
        f.lose(1);
        await assert.rejects(createPausedAudienceTest(f.db, config, review.id, review.hash, f.fetcher));
        (await f.db.prepare("UPDATE audience_test_jobs SET state='creating',worker='fixture-worker',heartbeat=$1 WHERE id=$2")
            .run(Date.now(), review.id));
        (await assert.rejects(async () => (await stopInterruptedAudienceTest(f.db, review.id)), /still recent/));
        (await f.db.prepare("UPDATE audience_test_jobs SET heartbeat=$1 WHERE id=$2").run(Date.now() - 301000, review.id));
        const stopped = (await stopInterruptedAudienceTest(f.db, review.id));
        assert.equal(stopped.state, "stopped");
        await assert.rejects(createPausedAudienceTest(f.db, config, review.id, review.hash, f.fetcher), /unknown outcome/);
        assert.equal(f.writes.length, 1);
        await reconcileAudienceTestObject(f.db, config, review.id, "campaign", "1001", f.fetcher);
        const done = await createPausedAudienceTest(f.db, config, review.id, review.hash, f.fetcher);
        assert.equal(done.state, "paused");
        assert.equal(f.writes.length, 9);
    }
    finally {
        (await f.db.close());
    }
});
test("incomplete legacy workflows block a new audience chain without any write", async () => {
    for (const kind of ["post", "complete"]) {
        const f = (await fixture());
        try {
            const review = await f.review();
            if (kind === "post")
                (await f.db.prepare("INSERT INTO post_launch_jobs(id,account,review,state) VALUES ('old',$1,'{}','stopped')").run(account));
            else
                (await f.db.prepare("INSERT INTO complete_campaign_jobs(id,account,plan,created_at) VALUES ('old',$1,'{}',$2)").run(account, new Date().toISOString()));
            await assert.rejects(createPausedAudienceTest(f.db, config, review.id, review.hash, f.fetcher), /incomplete/);
            assert.equal(f.writes.length, 0);
        }
        finally {
            (await f.db.close());
        }
    }
});
test("unapproved cross-account IDs or tampered ledger reviews cannot masquerade as matching snapshots", async () => {
    const f = (await fixture());
    try {
        const review = await f.review();
        const job = await createPausedAudienceTest(f.db, config, review.id, review.hash, f.fetcher);
        f.rows.get(job.objects[0].id).account_id = "999";
        await assert.rejects(audienceTestSnapshot(config, job, f.fetcher), /account/);
        (await f.db.prepare("UPDATE audience_test_jobs SET review=$1 WHERE id=$2").run(JSON.stringify({ ...review, totalDaily: 1 }), review.id));
        (await assert.rejects(async () => (await loadAudienceTestJob(f.db, review.id)), /inconsistent/));
    }
    finally {
        (await f.db.close());
    }
});
