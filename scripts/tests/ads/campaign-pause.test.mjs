import { test } from "node:test";
import assert from "node:assert/strict";
import { openTestLedger } from "../ads-workflow-database.mjs";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fetchPauseSnapshot, sendPause, validatePauseTarget, verifyPauseReview } from "../../../src/ads/lib/campaign-pause.ts";
import { preparePauseLedger, recordPauseRequest, recordVerifiedPause } from "../../../src/ads/lib/pause-ledger.ts";
const config = { token: "fixture", version: "v27.0" };
const account = "3802939053359868";
const row = { id: "123", account_id: account, name: "Campaign", status: "ACTIVE", effective_status: "ACTIVE" };
test("pause review verifies account ownership and live status", async () => {
    const snapshot = await fetchPauseSnapshot(config, account, "123", async () => Response.json(row));
    verifyPauseReview(snapshot, "Campaign");
    assert.throws(() => verifyPauseReview(snapshot, "Different"), /name changed/);
    assert.throws(() => verifyPauseReview({ ...snapshot, effectiveStatus: "PAUSED" }, "Campaign"), /no longer active/);
    assert.throws(() => verifyPauseReview({ ...snapshot, status: "PAUSED" }, "Campaign"), /no longer active/);
    await assert.rejects(fetchPauseSnapshot(config, account, "123", async () => Response.json({ ...row, account_id: "99" })), /belongs/);
    await assert.rejects(fetchPauseSnapshot(config, account, "123", async () => Response.json({ ...row, id: "124" })), /belongs/);
    assert.throws(() => validatePauseTarget("325761860503286", "123"), /restricted/);
    assert.throws(() => validatePauseTarget(account, "../123"), /Invalid/);
});
test("update sends only PAUSED and rejects ambiguous provider responses", async () => {
    const snapshot = await fetchPauseSnapshot(config, account, "123", async () => Response.json(row));
    await sendPause(config, snapshot, async (input, init) => {
        assert.equal(String(input), "https://graph.facebook.com/v27.0/123");
        assert.equal(init?.method, "POST");
        assert.deepEqual([...new URLSearchParams(String(init?.body))], [["status", "PAUSED"]]);
        return Response.json({ success: true });
    });
    await assert.rejects(sendPause(config, snapshot, async () => Response.json({ success: false })), /did not confirm/);
    await assert.rejects(sendPause(config, snapshot, async () => new Response("", { status: 500 })), /HTTP 500/);
});
test("pending requests survive reopening and block duplicate submissions", async () => {
    const dir = mkdtempSync(join(tmpdir(), "ads-pause-test-"));
    const path = join(dir, "ledger.sqlite");
    const request = { id: "request-1", account, campaignId: "123", name: "Campaign" };
    try {
        let db = await openTestLedger(path);
        (await preparePauseLedger(db));
        assert.equal((await recordPauseRequest(db, request, "2026-01-01")), true);
        (await db.close());
        db = await openTestLedger(path);
        (await preparePauseLedger(db));
        assert.equal((await recordPauseRequest(db, request, "2026-01-01")), false);
        assert.equal((await recordPauseRequest(db, { ...request, id: "request-2" }, "2026-01-01")), false);
        assert.equal((await recordPauseRequest(db, { ...request, id: "request-3", campaignId: "456" }, "2026-01-01")), true);
        (await recordVerifiedPause(db, "request-1"));
        (await assert.rejects(async () => (await recordVerifiedPause(db, "request-1"))));
        assert.equal((await recordPauseRequest(db, request, "2026-01-01")), false);
        (await db.close());
    }
    finally {
        rmSync(dir, { recursive: true, force: true });
    }
});
