import { test } from "node:test";
import assert from "node:assert/strict";
import { initialLabPlan } from "../../../src/ads/lib/audience-lab.ts";
import { appendAudienceTestHistory, createAudienceTestHistoryEntry, readAudienceTestHistory, removeAudienceTestHistoryEntry } from "../../../src/ads/lib/audience-test-history.ts";
const now = "2026-11-15T12:00:00.000Z";
const period = { since: "2026-11-01", until: "2026-11-07" };
const result = {
    key: "cell-1", id: "123", name: "Broad control", spend: 500, purchases: 2, value: 1000,
    dailyBudget: 500, targeting: "{\"age_min\":25}", attribution: "[{\"window_days\":7}]",
    optimization: "OFFSITE_CONVERSIONS", campaign: "456"
};
const entry = (id) => createAudienceTestHistoryEntry({
    id, savedAt: now, checkedAt: now, period, plan: structuredClone(initialLabPlan),
    results: [result], decision: "Keep broad control and review tracking."
});
test("saves complete run evidence, settings, dates, attribution and decision notes", () => {
    const saved = entry("00000000-0000-4000-8000-000000000001");
    assert.equal(saved.variable, "audience");
    assert.equal(saved.period.since, period.since);
    assert.equal(saved.plan.cells.length, 10);
    assert.equal(saved.plan.activeBatchKeys.length, 10);
    assert.equal(saved.results[0]?.purchases, 2);
    assert.equal(saved.results[0]?.roas, 2);
    assert.equal(readAudienceTestHistory([saved])[0]?.decision, "Keep broad control and review tracking.");
    assert.throws(() => createAudienceTestHistoryEntry({
        id: saved.id, savedAt: now, checkedAt: now, period, plan: structuredClone(initialLabPlan),
        results: [result], decision: " "
    }), /decision note/);
});
test("preserves missing metrics and blocks invalid, duplicate or over-capacity history", () => {
    const missing = entry("00000000-0000-4000-8000-000000000002");
    missing.results[0].spend = null;
    missing.results[0].purchases = null;
    missing.results[0].value = null;
    missing.results[0].roas = null;
    missing.results[0].cpa = null;
    assert.equal(readAudienceTestHistory([missing])[0]?.results[0]?.spend, null);
    assert.throws(() => readAudienceTestHistory([{ ...missing, account: "999" }]), /invalid or too large/);
    assert.throws(() => readAudienceTestHistory([{ ...missing, results: [{ ...missing.results[0], key: "unknown-cell" }] }]), /invalid or too large/);
    assert.throws(() => readAudienceTestHistory([{ ...missing,
            plan: { ...missing.plan, cells: [missing.plan.cells[0], ...missing.plan.cells.slice(1, -1), missing.plan.cells[0]] }
        }]), /invalid or too large/);
    assert.throws(() => appendAudienceTestHistory([missing], missing), /invalid or already saved/);
    assert.throws(() => appendAudienceTestHistory(Array.from({ length: 30 }, (_, index) => entry(`00000000-0000-4000-8000-${String(index + 10).padStart(12, "0")}`)), entry("00000000-0000-4000-8000-000000000003")), /full/);
});
test("appends and removes only a named existing history entry", () => {
    const first = entry("00000000-0000-4000-8000-000000000004");
    const second = entry("00000000-0000-4000-8000-000000000005");
    const saved = appendAudienceTestHistory([first], second);
    assert.equal(saved.length, 2);
    assert.equal(removeAudienceTestHistoryEntry(saved, first.id)[0]?.id, second.id);
    assert.throws(() => removeAudienceTestHistoryEntry(saved, "missing"), /not found/);
});
