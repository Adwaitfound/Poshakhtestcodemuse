import { test } from "node:test";
import assert from "node:assert/strict";
import { dailyPriorities } from "../../../src/ads/lib/daily-priorities.ts";
import { readReportContext, reportNavigationHref } from "../../../src/ads/lib/report-context.ts";
import { readRecoveryDraft, saveRecoveryDraft } from "../../../src/ads/lib/recovery-draft.ts";
import { readCampaignFormDraft } from "../../../src/ads/lib/campaign-form-draft.ts";
import { initialLabPlan, independentLabPlan } from "../../../src/ads/lib/audience-lab.ts";
const now = new Date("2026-11-15T12:00:00Z");
const period = { since: "2026-11-08", until: "2026-11-14" };
const selection = { range: "7d", period };
const account = (id, spend = 100, purchases = 10) => ({
    status: "connected", fetchedAt: now.toISOString(), data: { id, name: `Account ${id}`, currency: "INR", timezone: "Asia/Kolkata",
        status: 1, spend, purchases, purchaseValue: 200, roas: 2, cpa: 10, period }
});
const shop = { status: "connected", fetchedAt: now.toISOString(),
    data: { domain: "example.com", currency: "INR", timezone: "Asia/Kolkata", orders: 10, grossOrderValue: 300 } };
test("daily priorities cap three, use dated evidence and do not recommend automatic scale or pause", () => {
    const priorities = dailyPriorities([account("1", 50, 0), account("2", 900), account("3", 400)], shop, selection);
    assert.equal(priorities.length, 3);
    assert.match(priorities[0].title, /purchases/);
    assert.match(priorities[1].title, /Account 2/);
    assert.ok(priorities.every(item => item.source.includes("2026-11")));
    assert.ok(priorities.every(item => !item.href.startsWith("/ads/campaign-pause") && !item.href.startsWith("/ads/campaign-budget")));
    assert.match(priorities[0].href, /account=1&range=7d/);
    assert.match(dailyPriorities([account("1", 50, 0), account("2"), account("3")], shop, { range: "today", period })[0].source, /Today is incomplete/);
});
test("missing connections produce explicit action, not fabricated performance; empty spend is not failure", () => {
    const missing = dailyPriorities([{ status: "error", message: "No access" }], { status: "error", message: "Unavailable" }, selection);
    assert.equal(missing.length, 1);
    assert.match(missing[0].reason, /Missing results are not zero/);
    assert.equal(missing[0].href, "/ads/#connections");
    assert.ok(!dailyPriorities([account("1", 0), account("2", 0), account("3", 0)], shop, selection).some(item => item.title.includes("purchases")));
});
test("report handoffs preserve custom account/dates but never override explicit targets or unrelated workflows", () => {
    const context = readReportContext({ range: "custom", ...period, account: "1556543769812764", token: "not-carried" }, now);
    assert.deepEqual(context, { range: "custom", ...period, account: "1556543769812764" });
    const link = reportNavigationHref("/ads/explorer", context);
    assert.match(link, /account=1556543769812764/);
    assert.match(link, /since=2026-11-08/);
    for (const href of ["/ads/explorer?account=other&campaign=123", "/ads/#connections", "/ads/compare", "/ads/create", "/ads/test-scale", "https://example.com/"]) {
        assert.equal(reportNavigationHref(href, context), href);
    }
    assert.ok(!reportNavigationHref("/ads", context).includes("account"));
    assert.equal(reportNavigationHref("/ads/audience", null), "/ads/audience");
});
test("invalid saved filters fail explicitly; unsupported Shopify ranges remain visible for server validation", () => {
    for (const value of [null, {}, { range: "custom", since: "2026-11-99", until: period.until }, { range: "7d", account: "bad" }]) {
        assert.throws(() => readReportContext(value, now));
    }
    assert.equal(readReportContext({ range: "lifetime" }, now).range, "lifetime");
    assert.equal(reportNavigationHref("/ads/order-matches", { range: "lifetime" }), "/ads/order-matches?range=lifetime");
});
test("recovery reads validated account-labelled plans and rejects damaged envelopes", () => {
    const envelope = { version: 1, revision: "test-revision", savedAt: now.toISOString(), account: initialLabPlan.account, value: initialLabPlan };
    const loaded = readRecoveryDraft(JSON.stringify(envelope), independentLabPlan);
    assert.equal(loaded.value.account, initialLabPlan.account);
    for (const patch of [{ version: 2 }, { savedAt: "bad" }, { account: "999" }, { revision: "" }, { value: {} }]) {
        assert.throws(() => readRecoveryDraft(JSON.stringify({ ...envelope, ...patch }), independentLabPlan));
    }
});
test("recovery save guards changed copies, storage failures and explicit saved plan keys", () => {
    const values = new Map([["explicit-save", "keep me"]]);
    const storage = { getItem: (key) => values.get(key) ?? null, setItem: (key, value) => { values.set(key, value); } };
    const draft = { version: 1, revision: "revision-1", savedAt: now.toISOString(), account: initialLabPlan.account, value: initialLabPlan };
    const raw = saveRecoveryDraft(storage, "recovery", null, draft);
    assert.equal(storage.getItem("explicit-save"), "keep me");
    assert.throws(() => saveRecoveryDraft(storage, "recovery", null, draft), /Another tab/);
    const next = saveRecoveryDraft(storage, "recovery", raw, { ...draft, revision: "revision-2" });
    assert.notEqual(raw, next);
    assert.throws(() => saveRecoveryDraft({ getItem: () => null, setItem: () => { throw new Error("Quota exceeded"); } }, "recovery", null, draft), /Quota/);
});
test("full-campaign recovery permits incomplete input, strips approval/request material and rejects bad account/audience", () => {
    const source = { account: "1556543769812764", campaign: "Draft", adset: "", ad: "", budget: "", start: "", end: "",
        pixelId: "", creativeId: "", conversionDomain: "", audience: "manual", country: "IN", minAge: 25, maxAge: 65,
        gender: "all", requestId: "previous-submitted-id", confirm: true, fingerprint: "old", state: "approved" };
    const parsed = readCampaignFormDraft(source);
    assert.equal(parsed.requestId, "");
    assert.equal(parsed.budget, "");
    assert.ok(!("confirm" in parsed) && !("fingerprint" in parsed) && !("state" in parsed));
    assert.throws(() => readCampaignFormDraft({ ...source, account: "325761860503286" }));
    assert.throws(() => readCampaignFormDraft({ ...source, minAge: 17 }));
});
