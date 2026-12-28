import { test } from "node:test";
import assert from "node:assert/strict";
import { openTestLedger } from "../ads-workflow-database.mjs";
import { fetchBudgetSnapshot, formatPaise, rupeesToPaise, sendBudget, verifyBudgetReview } from "../../../src/ads/lib/campaign-budget.ts";
import { prepareBudgetLedger, recordBudgetRequest, recordVerifiedBudget } from "../../../src/ads/lib/budget-ledger.ts";
const config = { token: "fixture", version: "v27.0" };
const account = "3802939053359868";
const campaign = { id: "123", account_id: account, name: "Example", status: "ACTIVE", daily_budget: "400000" };
const fetcher = async (input) => String(input).includes("/act_")
    ? Response.json({ id: `act_${account}`, currency: "INR" }) : Response.json(campaign);
test("daily budgets convert precisely without floating-point rounding", () => {
    for (const [input, expected] of [["0.01", "1"], ["4000", "400000"], ["001.2", "120"], ["99999999.99", "9999999999"]]) {
        assert.equal(rupeesToPaise(input), expected);
    }
    assert.equal(formatPaise("400000"), "4000.00");
    for (const input of ["", "0", "-1", "1e2", ".1", "1.001", "1000000000"])
        assert.throws(() => rupeesToPaise(input));
});
test("review requires matching account, currency, status and unchanged campaign budget", async () => {
    const snapshot = await fetchBudgetSnapshot(config, account, "123", fetcher);
    verifyBudgetReview(snapshot, snapshot, "500000");
    assert.throws(() => verifyBudgetReview({ ...snapshot, dailyBudget: "1" }, snapshot, "500000"), /changed/);
    assert.throws(() => verifyBudgetReview({ ...snapshot, name: "Other" }, snapshot, "500000"), /changed/);
    assert.throws(() => verifyBudgetReview(snapshot, snapshot, "400000"), /same/);
    assert.throws(() => verifyBudgetReview({ ...snapshot, dailyBudget: null }, { ...snapshot, dailyBudget: null }, "500000"), /ad-set|Ad-set/);
    await assert.rejects(fetchBudgetSnapshot(config, account, "123", async (input) => String(input).includes("/act_")
        ? Response.json({ id: `act_${account}`, currency: "USD" }) : Response.json(campaign)), /INR/);
    await assert.rejects(fetchBudgetSnapshot(config, account, "123", async (input) => String(input).includes("/act_")
        ? Response.json({ id: `act_${account}`, currency: "INR" }) : Response.json({ ...campaign, account_id: "99" })), /ownership/);
    await assert.rejects(fetchBudgetSnapshot(config, account, "123", async (input) => String(input).includes("/act_")
        ? Response.json({ id: `act_${account}`, currency: "INR" }) : Response.json({ ...campaign, lifetime_budget: "1000" })), /lifetime/);
});
test("budget write sends only requested daily budget and rejects failed response", async () => {
    const snapshot = await fetchBudgetSnapshot(config, account, "123", fetcher);
    await sendBudget(config, snapshot, "500000", async (input, init) => {
        assert.equal(String(input), "https://graph.facebook.com/v27.0/123");
        assert.equal(init?.method, "POST");
        assert.deepEqual([...new URLSearchParams(String(init?.body))], [["daily_budget", "500000"]]);
        return Response.json({ success: true });
    });
    await assert.rejects(sendBudget(config, snapshot, "500000", async () => Response.json({ success: false })), /confirm/);
});
test("ledger blocks repeated requests and unresolved changes per campaign", async () => {
    const db = await openTestLedger(":memory:");
    try {
        (await prepareBudgetLedger(db));
        const snapshot = await fetchBudgetSnapshot(config, account, "123", fetcher);
        assert.equal((await recordBudgetRequest(db, "1", snapshot, "500000", "2026-01-01")), true);
        assert.equal((await recordBudgetRequest(db, "2", snapshot, "600000", "2026-01-01")), false);
        assert.equal((await recordBudgetRequest(db, "1", snapshot, "500000", "2026-01-01")), false);
        (await recordVerifiedBudget(db, "1"));
        (await assert.rejects(async () => (await recordVerifiedBudget(db, "1"))));
        assert.equal((await recordBudgetRequest(db, "2", snapshot, "600000", "2026-01-01")), true);
    }
    finally {
        (await db.close());
    }
});
