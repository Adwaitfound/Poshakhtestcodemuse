import { test } from "node:test";
import assert from "node:assert/strict";
import { readShellDraft } from "../../../src/ads/lib/shell-draft.ts";
import { readProductInputDraft } from "../../../src/ads/lib/product-input-draft.ts";
import { emptyCompleteDraft, readCompleteDraft } from "../../../src/ads/lib/campaign-draft.ts";
import { readRecoveryDraft } from "../../../src/ads/lib/recovery-draft.ts";
import { initialPlan, plannerAccounts, readCampaignPlanRecovery } from "../../../src/ads/lib/planner.ts";
test("shell recovery permits unfinished name but rejects invalid accounts, types and persisted approval", () => {
    assert.deepEqual(readShellDraft({ account: "1556543769812764", name: "", requestId: "old", confirm: true }), { account: "1556543769812764", name: "" });
    for (const value of [null, { account: "325761860503286", name: "bad" }, { account: "1556543769812764", name: "x".repeat(201) }])
        assert.throws(() => readShellDraft(value));
});
test("unfinished product inputs recover all three slots without approvals or arbitrary attributes", () => {
    const inputs = [{ name: "", category: "tops", features: "" }, { name: "Cotton kurti", category: "kurtis", features: "cotton" }, { name: "Saree", category: "sarees", features: "" }];
    const value = { account: "1556543769812764", inputs, approved: true };
    assert.deepEqual(readProductInputDraft(value), { account: value.account, inputs });
    assert.throws(() => readProductInputDraft({ ...value, inputs: inputs.slice(1) }));
    assert.throws(() => readProductInputDraft({ ...value, inputs: inputs.map(item => ({ ...item, category: "invalid" })) }));
    assert.throws(() => readProductInputDraft({ ...value, inputs: inputs.map(item => ({ ...item, features: "x".repeat(501) })) }));
});
test("planning notes preserve legacy valid shape and incomplete edits, strip extras and reject oversized invalid saved data", () => {
    assert.deepEqual(readCompleteDraft({ ...emptyCompleteDraft, approval: "old" }), emptyCompleteDraft);
    assert.throws(() => readCompleteDraft({ ...emptyCompleteDraft, account: "wrong" }));
    assert.throws(() => readCompleteDraft({ ...emptyCompleteDraft, copy: "x".repeat(5001) }));
    const envelope = { version: 1, revision: "notes-1", savedAt: "2026-11-15T17:00:00Z", account: emptyCompleteDraft.account, value: emptyCompleteDraft };
    assert.deepEqual(readRecoveryDraft(JSON.stringify(envelope), readCompleteDraft).value, emptyCompleteDraft);
    assert.throws(() => readRecoveryDraft(JSON.stringify({ ...envelope, account: "1556543769812764" }), readCompleteDraft));
});
test("two-account budget recovery labels both approved accounts and retains incomplete edits without approval material", () => {
    const value = { account: plannerAccounts, plan: { ...initialPlan, days: "" }, approved: true };
    assert.deepEqual(readCampaignPlanRecovery(value), { account: plannerAccounts, plan: value.plan });
    const envelope = { version: 1, revision: "both-1", savedAt: "2026-11-15T17:00:00Z", account: plannerAccounts, value };
    assert.deepEqual(readRecoveryDraft(JSON.stringify(envelope), readCampaignPlanRecovery).value.plan, value.plan);
    assert.throws(() => readCampaignPlanRecovery({ ...value, account: "1556543769812764/3802939053359868" }));
    assert.throws(() => readCampaignPlanRecovery({ ...value, plan: { ...initialPlan, creativeNotes: "x".repeat(5001) } }));
    assert.throws(() => readRecoveryDraft(JSON.stringify({ ...envelope, account: "1556543769812764" }), readCampaignPlanRecovery));
});
