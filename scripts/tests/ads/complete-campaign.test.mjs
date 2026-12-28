import { test } from "node:test";
import assert from "node:assert/strict";
import { openTestLedger } from "../ads-workflow-database.mjs";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkCompleteAssets, completeStepRequest, sendCompleteStep, validateCompleteCampaign, verifyCreatedStep } from "../../../src/ads/lib/complete-campaign.ts";
import { beginInitialAttempt, cancelUnsubmittedJob, claimRetry, confirmCompleteStep, getPendingVerification, listCompleteJobs, prepareCompleteLedger, recordCompleteJob, recordPendingStep, recordReturnedId, settleAttempt } from "../../../src/ads/lib/complete-ledger.ts";
const draft = {
    requestId: "7b6e97a7-6aa6-4f8d-81ab-2966072e55dc", account: "3802939053359868",
    campaign: "Sale", adset: "India", ad: "Ad", budget: "1000.25",
    start: "2030-01-02T10:00:00+05:30", end: "2030-01-05T10:00:00+05:30",
    pixelId: "123", creativeId: "456", conversionDomain: "poshakhfabrics.com",
    audience: "manual", country: "IN", minAge: 18, maxAge: 65, gender: "all"
};
const config = { token: "fixture", version: "v27.0" };
test("validates account, amounts, future India time, domain and audience", () => {
    assert.deepEqual(validateCompleteCampaign(draft), draft);
    for (const input of [
        { ...draft, account: "325761860503286" }, { ...draft, budget: "0" }, { ...draft, pixelId: "bad" },
        { ...draft, start: "2030-02-30T10:00:00+05:30" }, { ...draft, end: draft.start },
        { ...draft, conversionDomain: "https://example.com/a" }, { ...draft, minAge: 66 }
    ])
        assert.throws(() => validateCompleteCampaign(input));
});
test("all objects remain paused and targeting sets explicit audience mode", () => {
    for (const audience of ["manual", "advantage"]) {
        const input = validateCompleteCampaign({ ...draft, audience });
        const campaign = completeStepRequest(input, "campaign", {});
        const adset = completeStepRequest(input, "adset", { campaign: "77" });
        const ad = completeStepRequest(input, "ad", { campaign: "77", adset: "88" });
        assert.deepEqual([campaign.body.status, adset.body.status, ad.body.status], ["PAUSED", "PAUSED", "PAUSED"]);
        assert.equal(adset.body.daily_budget, "100025");
        assert.equal(JSON.parse(adset.body.targeting).targeting_automation.advantage_audience, audience === "manual" ? 0 : 1);
        assert.deepEqual(JSON.parse(ad.body.creative), { creative_id: "456" });
        assert.equal(new Set([campaign.key, adset.key, ad.key]).size, 3);
        assert.throws(() => completeStepRequest(input, "ad", { campaign: "77" }));
    }
});
test("ledger records each request before the write and blocks retries of pending steps", async () => {
    const db = await openTestLedger(":memory:");
    try {
        (await prepareCompleteLedger(db));
        assert.equal((await recordCompleteJob(db, draft, "2026-01-01")), true);
        (await assert.rejects(async () => (await recordCompleteJob(db, draft, "2026-01-01")), /incomplete/));
        (await assert.rejects(async () => (await recordCompleteJob(db, { ...draft, requestId: "another" }, "2026-01-01")), /incomplete/));
        assert.equal((await recordCompleteJob(db, { ...draft, requestId: "other-account", account: "1556543769812764" }, "2026-01-01")), true);
        const campaign = completeStepRequest(draft, "campaign", {});
        const adset = completeStepRequest(draft, "adset", { campaign: "77" });
        (await assert.rejects(async () => (await recordPendingStep(db, draft.requestId, "adset", adset))));
        assert.equal((await recordPendingStep(db, draft.requestId, "campaign", campaign)), true);
        assert.equal((await recordPendingStep(db, draft.requestId, "campaign", campaign)), false);
        (await assert.rejects(async () => (await recordPendingStep(db, draft.requestId, "adset", adset))));
        (await assert.rejects(async () => (await confirmCompleteStep(db, draft.requestId, "campaign", "77"))));
        (await assert.rejects(async () => (await getPendingVerification(db, draft.requestId, "campaign")), /recorded Meta ID/));
        (await recordReturnedId(db, draft.requestId, "campaign", "77"));
        assert.deepEqual((await getPendingVerification(db, draft.requestId, "campaign")), { account: draft.account, id: "77", parentId: undefined });
        (await assert.rejects(async () => (await recordReturnedId(db, draft.requestId, "campaign", "78"))));
        (await confirmCompleteStep(db, draft.requestId, "campaign", "77"));
        assert.equal((await recordPendingStep(db, draft.requestId, "adset", adset)), true);
        (await recordReturnedId(db, draft.requestId, "adset", "88"));
        assert.deepEqual((await getPendingVerification(db, draft.requestId, "adset")), { account: draft.account, id: "88", parentId: "77" });
        (await confirmCompleteStep(db, draft.requestId, "adset", "88"));
        const ad = completeStepRequest(draft, "ad", { campaign: "77", adset: "88" });
        assert.equal((await recordPendingStep(db, draft.requestId, "ad", ad)), true);
        (await recordReturnedId(db, draft.requestId, "ad", "99"));
        (await confirmCompleteStep(db, draft.requestId, "ad", "99"));
        assert.equal((await recordCompleteJob(db, draft, "2026-01-01")), false);
        assert.equal((await recordCompleteJob(db, { ...draft, requestId: "new" }, "2026-01-01")), true);
        (await assert.rejects(async () => (await confirmCompleteStep(db, draft.requestId, "campaign", "78"))));
    }
    finally {
        (await db.close());
    }
});
test("cancelling an unsubmitted job is durable and blocks a later pending step", async () => {
    const dir = mkdtempSync(join(tmpdir(), "poshakh-ledger-test-"));
    const path = join(dir, "ledger.sqlite");
    let first = await openTestLedger(path);
    try {
        (await prepareCompleteLedger(first));
        (await recordCompleteJob(first, draft, "2026-01-01T00:00:00.000Z"));
        const second = await openTestLedger(path);
        try {
            (await cancelUnsubmittedJob(second, draft.requestId, "2026-01-02T00:00:00.000Z"));
            assert.equal((await recordPendingStep(first, draft.requestId, "campaign", completeStepRequest(draft, "campaign", {}))), false);
            (await assert.rejects(async () => (await cancelUnsubmittedJob(first, draft.requestId, "2026-01-02T00:00:00.000Z")), /already resolved/));
        }
        finally {
            (await second.close());
        }
        (await first.close());
        first = await openTestLedger(path);
        assert.equal((await listCompleteJobs(first))[0]?.resolution?.resolution, "cancelled_before_submission");
        assert.equal((await recordCompleteJob(first, { ...draft, requestId: "new" }, "2026-01-03T00:00:00.000Z")), true);
    }
    finally {
        (await first.close());
        rmSync(dir, { recursive: true });
    }
});
test("cancellation refuses any recorded step, even one without a returned ID", async () => {
    const db = await openTestLedger(":memory:");
    try {
        (await prepareCompleteLedger(db));
        (await recordCompleteJob(db, draft, "2026-01-01"));
        (await recordPendingStep(db, draft.requestId, "campaign", completeStepRequest(draft, "campaign", {})));
        (await assert.rejects(async () => (await cancelUnsubmittedJob(db, draft.requestId, "2026-01-02")), /recorded step/));
        (await assert.rejects(async () => (await recordCompleteJob(db, { ...draft, requestId: "new" }, "2026-01-03")), /incomplete/));
    }
    finally {
        (await db.close());
    }
});
test("provider calls use unique idempotency header and reject uncertain results", async () => {
    const request = completeStepRequest(draft, "campaign", {});
    assert.equal(await sendCompleteStep(config, draft.account, request, async (_input, init) => {
        assert.equal(new Headers(init?.headers).get("x-client-idempotent-key"), request.key);
        assert.equal(new URLSearchParams(String(init?.body)).get("status"), "PAUSED");
        return Response.json({ id: "77" });
    }), "77");
    await assert.rejects(sendCompleteStep(config, draft.account, request, async () => new Response("", { status: 500 })), /uncertain/);
    await assert.rejects(sendCompleteStep(config, draft.account, request, async () => Response.json({ id: "bad" })), /uncertain/);
    await assert.rejects(sendCompleteStep(config, draft.account, { ...request, body: { ...request.body, status: "ACTIVE" } }), /Invalid paused/);
    await assert.rejects(sendCompleteStep(config, "325761860503286", request), /Invalid paused/);
});
test("retry claims exact paused request once, with conservative timing and durable in-flight blocking", async () => {
    const dir = mkdtempSync(join(tmpdir(), "poshakh-retry-test-")), path = join(dir, "ledger.sqlite");
    let db = await openTestLedger(path);
    try {
        (await prepareCompleteLedger(db));
        const start = Date.parse("2026-01-01T00:00:00.000Z"), request = completeStepRequest(draft, "campaign", {});
        (await recordCompleteJob(db, draft, new Date(start).toISOString()));
        (await beginInitialAttempt(db, draft.requestId, "campaign", request));
        (await assert.rejects(async () => (await claimRetry(db, draft.requestId, "campaign", JSON.stringify(request), start + 180000)), /eligible/));
        (await settleAttempt(db, draft.requestId, "campaign", new Date(start + 1000).toISOString()));
        (await assert.rejects(async () => (await claimRetry(db, draft.requestId, "campaign", JSON.stringify(request), start + 120000)), /two minutes/));
        (await assert.rejects(async () => (await claimRetry(db, draft.requestId, "campaign", "{}", start + 121000)), /eligible/));
        (await assert.rejects(async () => (await claimRetry(db, draft.requestId, "campaign", JSON.stringify(request), start + 6 * 86400000)), /six days/));
        const retry = (await claimRetry(db, draft.requestId, "campaign", JSON.stringify(request), start + 121000));
        assert.deepEqual(retry.request, request);
        const other = await openTestLedger(path);
        try {
            (await assert.rejects(async () => (await claimRetry(other, draft.requestId, "campaign", JSON.stringify(request), start + 121000)), /eligible/));
        }
        finally {
            (await other.close());
        }
        (await db.close());
        db = await openTestLedger(path);
        (await assert.rejects(async () => (await claimRetry(db, draft.requestId, "campaign", JSON.stringify(request), start + 400000)), /eligible/));
        (await recordReturnedId(db, draft.requestId, "campaign", "77"));
        (await settleAttempt(db, draft.requestId, "campaign", new Date(start + 400000).toISOString()));
        (await assert.rejects(async () => (await claimRetry(db, draft.requestId, "campaign", JSON.stringify(request), start + 600000)), /eligible/));
    }
    finally {
        (await db.close());
        rmSync(dir, { recursive: true });
    }
});
test("retry rejects legacy attempts without send tracking", async () => {
    const db = await openTestLedger(":memory:");
    try {
        (await prepareCompleteLedger(db));
        const start = Date.parse("2026-01-01T00:00:00.000Z");
        (await recordCompleteJob(db, draft, new Date(start).toISOString()));
        const request = completeStepRequest(draft, "campaign", {});
        (await recordPendingStep(db, draft.requestId, "campaign", request));
        (await assert.rejects(async () => (await claimRetry(db, draft.requestId, "campaign", JSON.stringify(request), start + 180000)), /eligible/));
    }
    finally {
        (await db.close());
    }
});
test("ad-set retry requires the confirmed original campaign parent", async () => {
    const db = await openTestLedger(":memory:");
    try {
        (await prepareCompleteLedger(db));
        const start = Date.parse("2026-01-01T00:00:00.000Z");
        (await recordCompleteJob(db, draft, new Date(start).toISOString()));
        const campaign = completeStepRequest(draft, "campaign", {});
        (await beginInitialAttempt(db, draft.requestId, "campaign", campaign));
        (await recordReturnedId(db, draft.requestId, "campaign", "77"));
        (await confirmCompleteStep(db, draft.requestId, "campaign", "77"));
        (await settleAttempt(db, draft.requestId, "campaign", new Date(start + 1000).toISOString()));
        const adset = completeStepRequest(draft, "adset", { campaign: "77" });
        (await beginInitialAttempt(db, draft.requestId, "adset", adset));
        (await settleAttempt(db, draft.requestId, "adset", new Date(start + 2000).toISOString()));
        (await db.prepare("UPDATE complete_campaign_steps SET status='pending' WHERE job_id=$1 AND step='campaign'").run(draft.requestId));
        (await assert.rejects(async () => (await claimRetry(db, draft.requestId, "adset", JSON.stringify(adset), start + 130000)), /parent/));
        (await db.prepare("UPDATE complete_campaign_steps SET status='confirmed' WHERE job_id=$1 AND step='campaign'").run(draft.requestId));
        assert.equal((await claimRetry(db, draft.requestId, "adset", JSON.stringify(adset), start + 130000)).parentId, "77");
    }
    finally {
        (await db.close());
    }
});
test("ad retry requires both confirmed parents and an identical settled paused request", async () => {
    const db = await openTestLedger(":memory:");
    try {
        (await prepareCompleteLedger(db));
        const start = Date.parse("2026-01-01T00:00:00.000Z");
        (await recordCompleteJob(db, draft, new Date(start).toISOString()));
        for (const [step, id, parents] of [
            ["campaign", "77", {}],
            ["adset", "88", { campaign: "77" }]
        ]) {
            const request = completeStepRequest(draft, step, parents);
            (await beginInitialAttempt(db, draft.requestId, step, request));
            (await recordReturnedId(db, draft.requestId, step, id));
            (await confirmCompleteStep(db, draft.requestId, step, id));
            (await settleAttempt(db, draft.requestId, step, new Date(start + 1000).toISOString()));
        }
        const ad = completeStepRequest(draft, "ad", { campaign: "77", adset: "88" });
        (await beginInitialAttempt(db, draft.requestId, "ad", ad));
        (await settleAttempt(db, draft.requestId, "ad", new Date(start + 2000).toISOString()));
        const stored = JSON.stringify(ad), now = start + 130000;
        (await assert.rejects(async () => (await claimRetry(db, draft.requestId, "ad", "{}", now)), /eligible/));
        (await assert.rejects(async () => (await claimRetry(db, draft.requestId, "ad", stored, start + 121999)), /two minutes/));
        (await db.prepare("UPDATE complete_campaign_steps SET status='pending' WHERE job_id=$1 AND step='campaign'").run(draft.requestId));
        (await assert.rejects(async () => (await claimRetry(db, draft.requestId, "ad", stored, now)), /campaign parent/));
        (await db.prepare("UPDATE complete_campaign_steps SET status='confirmed' WHERE job_id=$1 AND step='campaign'").run(draft.requestId));
        (await db.prepare("UPDATE complete_campaign_steps SET status='pending' WHERE job_id=$1 AND step='adset'").run(draft.requestId));
        (await assert.rejects(async () => (await claimRetry(db, draft.requestId, "ad", stored, now)), /ad-set parent/));
        (await db.prepare("UPDATE complete_campaign_steps SET status='confirmed', object_id='89' WHERE job_id=$1 AND step='adset'").run(draft.requestId));
        (await assert.rejects(async () => (await claimRetry(db, draft.requestId, "ad", stored, now)), /ad-set parent/));
        (await db.prepare("UPDATE complete_campaign_steps SET object_id='88' WHERE job_id=$1 AND step='adset'").run(draft.requestId));
        const retry = (await claimRetry(db, draft.requestId, "ad", stored, now));
        assert.deepEqual(retry.request, ad);
        assert.equal(retry.parentId, "88");
        assert.equal(retry.campaignId, "77");
        (await assert.rejects(async () => (await claimRetry(db, draft.requestId, "ad", stored, now)), /eligible/));
    }
    finally {
        (await db.close());
    }
});
test("a lost response can be reconciled with the identical request without creating a second object", async () => {
    const db = await openTestLedger(":memory:");
    try {
        (await prepareCompleteLedger(db));
        const start = Date.parse("2026-01-01T00:00:00.000Z"), request = completeStepRequest(draft, "campaign", {});
        (await recordCompleteJob(db, draft, new Date(start).toISOString()));
        (await beginInitialAttempt(db, draft.requestId, "campaign", request));
        let creates = 0, storedKey = "", storedBody = "";
        const provider = async (_url, init) => {
            const key = new Headers(init?.headers).get("x-client-idempotent-key") ?? "", body = String(init?.body);
            if (!storedKey) {
                storedKey = key;
                storedBody = body;
                creates++;
                throw new TypeError("connection lost after creation");
            }
            assert.equal(key, storedKey);
            assert.equal(body, storedBody);
            return Response.json({ id: "77" });
        };
        await assert.rejects(sendCompleteStep(config, draft.account, request, provider), /connection lost/);
        (await settleAttempt(db, draft.requestId, "campaign", new Date(start + 1000).toISOString()));
        const retry = (await claimRetry(db, draft.requestId, "campaign", JSON.stringify(request), start + 121000));
        const id = await sendCompleteStep(config, retry.account, retry.request, provider);
        (await recordReturnedId(db, draft.requestId, "campaign", id));
        await verifyCreatedStep(config, draft.account, "campaign", id, undefined, async () => Response.json({
            id, account_id: draft.account, status: "PAUSED"
        }));
        (await confirmCompleteStep(db, draft.requestId, "campaign", id));
        (await settleAttempt(db, draft.requestId, "campaign", new Date(start + 122000).toISOString()));
        assert.equal(creates, 1);
        (await assert.rejects(async () => (await claimRetry(db, draft.requestId, "campaign", JSON.stringify(request), start + 300000)), /eligible/));
    }
    finally {
        (await db.close());
    }
});
test("preflight verifies active INR account, creative ownership and accessible pixel", async () => {
    const fetcher = async (input) => {
        const url = String(input);
        if (url.includes("/adspixels"))
            return Response.json({ data: [{ id: "123", name: "Pixel" }] });
        if (url.includes("/act_"))
            return Response.json({ id: `act_${draft.account}`, currency: "INR", timezone_name: "Asia/Kolkata", account_status: 1 });
        return Response.json({ id: "456", account_id: draft.account });
    };
    await checkCompleteAssets(config, draft, fetcher);
    await assert.rejects(checkCompleteAssets(config, { ...draft, pixelId: "999" }, fetcher), /pixel/);
    await assert.rejects(checkCompleteAssets(config, draft, async (input) => String(input).includes("/456?")
        ? Response.json({ id: "456", account_id: "999" }) : fetcher(input)), /creative/);
});
test("each created object is reread and must remain paused with matching parent", async () => {
    await verifyCreatedStep(config, draft.account, "adset", "88", "77", async () => Response.json({
        id: "88", account_id: draft.account, status: "PAUSED", campaign_id: "77"
    }));
    await assert.rejects(verifyCreatedStep(config, draft.account, "ad", "99", "88", async () => Response.json({
        id: "99", account_id: draft.account, status: "ACTIVE", adset_id: "88"
    })), /paused/);
    await assert.rejects(verifyCreatedStep(config, draft.account, "adset", "88", "77", async () => Response.json({
        id: "88", account_id: draft.account, status: "PAUSED", campaign_id: "other"
    })), /parent/);
});
