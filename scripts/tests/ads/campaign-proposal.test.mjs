import { test } from "node:test";
import assert from "node:assert/strict";
import { screenDemographics, deliveryLocations } from "../../../src/ads/lib/audience-analysis.ts";
import { collectCampaignProposal } from "../../../src/ads/lib/campaign-proposal.ts";
import { rankCreativeAds } from "../../../src/ads/lib/creative-suggestion.ts";
const row = (dimensions, purchases, value, spend = 100) => ({ dimensions, purchases, value, spend, impressions: 1000 });
const section = (...rows) => ({ status: "connected", rows });
test("demographic screen requires 20 purchases, known adult dimensions and above-baseline ROAS", () => {
    const leader = row(["25-34", "female"], 20, 400);
    assert.deepEqual(screenDemographics(section(leader, row(["35-44", "female"], 20, 100))).candidate, leader);
    assert.equal(screenDemographics(section({ ...leader, purchases: 19 }, row(["35-44", "female"], 20, 100))).candidate, null);
    assert.equal(screenDemographics(section({ ...leader, dimensions: ["unknown", "female"] }, row(["35-44", "female"], 20, 100))).candidate, null);
    assert.equal(screenDemographics(section(leader)).candidate, null);
    assert.equal(screenDemographics(section(leader, { ...leader, dimensions: ["35-44", "female"] }, row(["45-54", "male"], 1, 0))).candidate, null);
    assert.equal(screenDemographics(section(leader, { ...leader, value: null })).candidate, null);
    assert.equal(screenDemographics({ status: "error", message: "Unavailable" }).candidate, null);
});
test("locations show India delivery concentration, never a purchase ranking", () => {
    const result = deliveryLocations(section(row(["US", "California"], 50, 900, 999), row(["IN", "Maharashtra"], 0, 0, 500), row(["IN", "Delhi"], 30, 2000, 100)));
    assert.equal(result[0]?.dimensions[1], "Maharashtra");
    assert.equal(result.length, 2);
});
test("ranked creative evidence retains video identity without changing candidate ranking", () => {
    const report = { accountId: "1", accountName: "Test", currency: "INR", timezone: "Asia/Kolkata",
        unmatchedAds: 0, unmatchedAdInsights: 0, unmatchedCampaignInsights: 0, campaigns: [
            { id: "10", name: "Sales", status: "PAUSED", objective: "OUTCOME_SALES", performance: null, ads: [
                    { id: "20", name: "Video", status: "PAUSED", campaignId: "10",
                        creative: { id: "30", name: "Video", title: null, body: null, thumbnail: null, videoId: "40" },
                        performance: { spend: 100, purchases: 5, value: 300 } }
                ] }
        ] };
    assert.equal(rankCreativeAds(report)[0]?.videoId, "40");
    assert.equal(rankCreativeAds(report)[0]?.adName, "Video");
    assert.equal(rankCreativeAds(report)[0]?.adId, "20");
    assert.equal(rankCreativeAds(report)[0]?.creativeName, "Video");
    assert.equal(rankCreativeAds(report)[0]?.creativeId, "30");
    assert.equal(rankCreativeAds(report)[0]?.campaignName, "Sales");
});
test("proposal preserves both account failures, skips further account calls, and reports unconfigured Shopify", async () => {
    const ids = ["3802939053359868", "1556543769812764"], paths = [];
    const fetcher = async (input) => {
        const url = new URL(String(input));
        paths.push(url.pathname);
        if (url.pathname.endsWith("/insights"))
            return Response.json({ data: [] });
        return Response.json({ error: { code: 80004, error_subcode: 2446079 } }, { status: 400 });
    };
    const result = await collectCampaignProposal({ ids, token: "fixture", version: "v27.0" }, null, fetcher);
    assert.equal(result.accounts.length, 2);
    assert.equal(result.accountChoice, null);
    assert.equal(result.products.status, "error");
    assert.equal(result.regions.status, "error");
    assert.equal(paths.length, 4);
    assert.ok(result.accounts.every(account => account.audience.status === "error" && account.creatives.status === "error"));
    await assert.rejects(collectCampaignProposal({ ids: [], token: "fixture", version: "v27.0" }, null, fetcher), /Both approved/);
});
