import { test } from "node:test";
import assert from "node:assert/strict";
import { suggestCreative } from "../../../src/ads/lib/creative-suggestion.ts";
const period = { since: "2026-10-01", until: "2026-10-30" };
const ad = { id: "11", name: "Ad", status: "ACTIVE", campaignId: "1",
    creative: { id: "22", name: "Creative", title: null, body: null, thumbnail: null, videoId: null },
    performance: { spend: 100, purchases: 5, value: 250 } };
const report = { accountId: "123", accountName: "Account", currency: "INR", timezone: "Asia/Kolkata",
    unmatchedAds: 0, unmatchedAdInsights: 0, unmatchedCampaignInsights: 0,
    campaigns: [{ id: "1", name: "Sales", status: "ACTIVE", objective: "OUTCOME_SALES", performance: null, ads: [ad] }] };
test("screens sales ads by ad-level purchase ROAS with minimum evidence", () => {
    const second = { ...ad, id: "12", creative: { ...ad.creative, id: "23" }, performance: { spend: 100, purchases: 6, value: 300 } };
    const input = { ...report, campaigns: [{ ...report.campaigns[0], ads: [ad, second] }] };
    assert.equal(suggestCreative(input, period).candidate?.creativeId, "23");
    assert.equal(suggestCreative({ ...input, campaigns: [{ ...input.campaigns[0], objective: "OUTCOME_TRAFFIC" }] }, period).candidate, null);
    assert.equal(suggestCreative({ ...report, campaigns: [{ ...report.campaigns[0], ads: [{ ...ad, status: "DISAPPROVED" }] }] }, period).candidate, null);
    assert.equal(suggestCreative({ ...report, campaigns: [{ ...report.campaigns[0], ads: [{ ...ad, performance: { spend: 100, purchases: 4, value: 300 } }] }] }, period).candidate, null);
});
test("refuses incomplete reports and incompatible currencies", () => {
    assert.throws(() => suggestCreative({ ...report, unmatchedAds: 1 }, period), /incomplete/);
    assert.throws(() => suggestCreative({ ...report, unmatchedAdInsights: 1 }, period), /incomplete/);
    assert.throws(() => suggestCreative({ ...report, currency: "USD" }, period), /INR/);
});
