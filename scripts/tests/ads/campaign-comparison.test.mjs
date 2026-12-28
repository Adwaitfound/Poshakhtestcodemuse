import { test } from "node:test";
import assert from "node:assert/strict";
import { fetchCampaignOptions, loadComparisonSide } from "../../../src/ads/lib/campaign-comparison.ts";
import { newMatchSummary } from "../../../src/ads/lib/order-matching.ts";
const now = new Date("2026-11-14T12:00:00Z");
const config = { token: "fixture", version: "v20.0", ids: ["1", "2", "3"] };
const report = {
    accountId: "1", accountName: "Test", currency: "INR", timezone: "Asia/Kolkata",
    campaigns: [
        { id: "10", name: "Master Sales Ad", status: "ARCHIVED", objective: "SALES", performance: null, ads: [] },
        { id: "20", name: "Another campaign", status: "ACTIVE", objective: "SALES", performance: null, ads: [] }
    ], unmatchedAds: 0, unmatchedCampaignInsights: 0, unmatchedAdInsights: 0
};
const summary = newMatchSummary();
summary.groups = [
    { campaign: { id: "10", accountId: "1", name: "Master" }, ad: null, orders: 2, value: 100 },
    { campaign: { id: "10", accountId: "1", name: "Master" }, ad: { id: "30", campaignId: "10", accountId: "1", name: "Ad" }, orders: 1, value: 50 },
    { campaign: { id: "20", accountId: "1", name: "Other" }, ad: null, orders: 7, value: 900 }
];
let calls = 0;
const deps = {
    resolve: async (_config, _id, period) => period ?? { since: "2024-01-01", until: "2026-11-13" },
    explorer: async () => report,
    campaigns: async () => [],
    attribution: async () => { calls++; return { summary, currency: "INR" }; },
    shopConfig: () => ({ domain: "test.myshopify.com", version: "2026-10", token: "fixture" })
};
test("campaign choices load independently of ad and insight requests", async () => {
    const requests = [];
    const fetcher = async (input) => {
        requests.push(String(input));
        return Response.json({ data: [{ id: "10", name: "Master Sales Ad", effective_status: "ARCHIVED" }] });
    };
    assert.deepEqual(await fetchCampaignOptions(config, "1", fetcher), [{ id: "10", name: "Master Sales Ad", status: "ARCHIVED" }]);
    assert.equal(requests.length, 1);
    assert.match(requests[0], /\/campaigns\?/);
    await assert.rejects(fetchCampaignOptions(config, "1", async () => Response.json({ data: [
            { id: "10", name: "One", effective_status: "ACTIVE" }, { id: "10", name: "Two", effective_status: "PAUSED" }
        ] })), /duplicate/);
});
test("unique default campaign and lifetime never request Shopify", async () => {
    calls = 0;
    const result = await loadComparisonSide(config, {}, "lifetime", "Master Sales Ad", now, deps);
    assert.equal(result.campaign?.id, "10");
    assert.deepEqual(result.period, { since: "2024-01-01", until: "2026-11-13" });
    assert.equal(result.matches?.status, "unavailable");
    assert.equal(calls, 0);
});
test("eligible dates sum campaign-only and ad matches without other campaigns", async () => {
    const result = await loadComparisonSide(config, { range: "30d", campaign: "10" }, "90d", "", now, deps);
    assert.deepEqual(result.matches, { status: "connected", orders: 3, value: 150, currency: "INR" });
    assert.equal(result.selection.range, "30d");
});
test("explicit missing campaign, duplicate default names and invalid accounts are not silently replaced", async () => {
    const missing = await loadComparisonSide(config, { campaign: "999" }, "30d", "Master Sales Ad", now, deps);
    assert.equal(missing.campaign, null);
    assert.match(missing.campaignError, /not returned/);
    const duplicate = await loadComparisonSide(config, {}, "30d", "Master Sales Ad", now, { ...deps, explorer: async () => ({ ...report, campaigns: [report.campaigns[0], { ...report.campaigns[0], id: "11" }] }) });
    assert.equal(duplicate.campaign, null);
    await assert.rejects(loadComparisonSide(config, { account: "9" }, "30d", "", now, deps), /configured account/);
    await assert.rejects(loadComparisonSide(config, { campaign: "bad" }, "30d", "", now, deps), /valid campaign/);
    await assert.rejects(loadComparisonSide(config, { range: "custom", since: "2026-02-30", until: "2026-03-01" }, "30d", "", now, deps), /valid calendar/);
});
test("a uniquely archived exact-name campaign is preferred when names repeat", async () => {
    const result = await loadComparisonSide(config, {}, "lifetime", "Master Sales Ad", now, {
        ...deps, explorer: async () => ({ ...report, campaigns: [report.campaigns[0], { ...report.campaigns[0], id: "11", status: "PAUSED" }] })
    });
    assert.equal(result.campaign?.id, "10");
});
test("Shopify failure is unavailable rather than a zero; Meta failure propagates", async () => {
    const result = await loadComparisonSide(config, { campaign: "10" }, "30d", "", now, { ...deps, attribution: async () => { throw new Error("Provider rejected query"); } });
    assert.deepEqual(result.matches, { status: "unavailable", message: "Provider rejected query" });
    await assert.rejects(loadComparisonSide(config, {}, "30d", "", now, { ...deps, explorer: async () => { throw new Error("Meta failed"); } }), /Meta failed/);
});
