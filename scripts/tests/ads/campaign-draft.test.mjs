import { test } from "node:test";
import assert from "node:assert/strict";
import { draftIssues, emptyCompleteDraft, readCompleteDraft } from "../../../src/ads/lib/campaign-draft.ts";
const draft = { ...emptyCompleteDraft, campaign: "Campaign", adset: "Ad set", budget: "1000",
    start: "2026-11-15T10:00", end: "2026-11-22T10:00", creativeId: "123" };
test("full campaign draft validates account, schedule, budget and creative", () => {
    assert.deepEqual(draftIssues(draft), []);
    assert.ok(draftIssues({ ...draft, account: "3", budget: "0", end: draft.start, creativeId: "" }).length >= 4);
    assert.ok(draftIssues({ ...draft, minAge: "65", maxAge: "18" }).some(issue => issue.includes("ages")));
});
test("new creative requires HTTPS product URL, copy and media notes", () => {
    const fresh = { ...draft, creative: "new", productUrl: "https://example.com/product", copy: "Copy", mediaNotes: "Image" };
    assert.deepEqual(draftIssues(fresh), []);
    assert.equal(draftIssues({ ...fresh, productUrl: "http://example.com", copy: "", mediaNotes: "" }).length, 3);
});
test("stored drafts round-trip and invalid formats are rejected", () => {
    assert.deepEqual(readCompleteDraft(draft), draft);
    assert.throws(() => readCompleteDraft({ ...draft, audience: "invalid" }), /invalid choices/);
    assert.throws(() => readCompleteDraft({ ...draft, budget: 100 }), /invalid/);
});
