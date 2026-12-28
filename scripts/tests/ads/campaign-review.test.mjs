import { test } from "node:test";
import assert from "node:assert/strict";
import { buildCampaignReview } from "../../../src/ads/lib/campaign-review.ts";
import { buildActionBrief } from "../../../src/ads/lib/action-brief.ts";
const report = {
    accountId: "1", accountName: "Example", currency: "INR", timezone: "Asia/Kolkata",
    unmatchedAds: 0, unmatchedCampaignInsights: 0, unmatchedAdInsights: 0,
    campaigns: [
        { id: "10", name: "One", status: "ACTIVE", objective: "SALES", performance: { spend: 500, purchases: 5, value: 1000 },
            ads: [
                { id: "20", campaignId: "10", name: "Ad", status: "ACTIVE", creative: null, performance: { spend: 300, purchases: 2, value: 600 } },
                { id: "21", campaignId: "10", name: "Other", status: "ACTIVE", creative: null, performance: null }
            ] },
        { id: "11", name: "Two", status: "PAUSED", objective: "SALES", performance: null, ads: [] }
    ]
};
const campaign = { id: "10", accountId: "1", name: "One" };
const groups = [
    { campaign, ad: { id: "20", campaignId: "10", accountId: "1", name: "Ad" }, orders: 2, value: 300 },
    { campaign, ad: null, orders: 3, value: 500 },
    { campaign: { id: "50", accountId: "2", name: "Other account" }, ad: null, orders: 50, value: 5000 }
];
test("campaign-only and ad matches are counted once at the correct level and account", () => {
    const review = buildCampaignReview(report, groups);
    const first = review.campaigns[0];
    assert.ok(first);
    assert.deepEqual(first.match, { orders: 5, value: 800 });
    assert.deepEqual(first.campaignOnly, { orders: 3, value: 500 });
    assert.deepEqual(first.ads[0]?.match, { orders: 2, value: 300 });
    assert.deepEqual(first.ads[1]?.match, { orders: 0, value: 0 });
    assert.equal(first.flag, "investigate");
    assert.equal(first.ads[0]?.flag, "limited");
    assert.equal(first.ads[1]?.flag, "incomplete");
    assert.equal(review.campaigns[1]?.flag, "incomplete");
    assert.equal(review.unmatchedGroups, 0);
});
test("creative screen requires ad-level Meta purchases and ad-level Shopify matches", () => {
    const campaign = report.campaigns[0];
    const ad = campaign?.ads[0];
    assert.ok(campaign && ad && ad.performance);
    const updated = { ...report, campaigns: [{ ...campaign, ads: [{ ...ad, performance: { ...ad.performance, purchases: 5 } }] }] };
    assert.equal(buildCampaignReview(updated, groups).campaigns[0]?.ads[0]?.flag, "investigate");
    assert.equal(buildCampaignReview(updated, groups.filter(group => !group.ad)).campaigns[0]?.ads[0]?.flag, "limited");
});
test("unavailable Shopify data is distinct from a successful zero-match result", () => {
    const unavailable = buildCampaignReview(report, null).campaigns[0];
    const none = buildCampaignReview(report, []).campaigns[0];
    assert.ok(unavailable && none);
    assert.equal(unavailable.match, null);
    assert.equal(unavailable.ads[0]?.match, null);
    assert.equal(unavailable.flag, "incomplete");
    assert.deepEqual(none.match, { orders: 0, value: 0 });
    assert.equal(none.flag, "limited");
});
test("screening needs five purchases, nonzero spend and a matching Shopify order", () => {
    const campaign = report.campaigns[0];
    assert.ok(campaign && campaign.performance);
    for (const performance of [
        { ...campaign.performance, purchases: 4 },
        { ...campaign.performance, spend: 0 }
    ]) {
        const changed = { ...report, campaigns: [{ ...campaign, performance }] };
        assert.equal(buildCampaignReview(changed, groups).campaigns[0]?.flag, "limited");
    }
});
test("groups for missing campaigns or ads are flagged instead of silently lost", () => {
    const unmatched = [
        ...groups,
        { campaign: { id: "99", accountId: "1", name: "Missing" }, ad: null, orders: 1, value: 50 },
        { campaign, ad: { id: "99", campaignId: "10", accountId: "1", name: "Missing ad" }, orders: 1, value: 50 }
    ];
    const review = buildCampaignReview(report, unmatched);
    assert.equal(review.unmatchedGroups, 2);
    assert.equal(review.campaigns[0]?.match?.orders, 6);
});
test("action brief selects highest-spend eligible campaigns, never missing or zero spend", () => {
    const base = report.campaigns[0];
    assert.ok(base);
    const sales = { ...base, objective: "OUTCOME_SALES" };
    const paused = { ...sales, id: "30", status: "PAUSED" };
    const traffic = { ...sales, id: "31", objective: "OUTCOME_TRAFFIC", performance: { spend: 300, purchases: 0, value: 0 } };
    const high = { ...sales, id: "32", performance: { spend: 800, purchases: 4, value: 400 } };
    const atGoal = { ...sales, id: "33", performance: { spend: 1000, purchases: 30, value: 3000 } };
    const unavailable = { ...sales, id: "34", performance: null };
    const zero = { ...sales, id: "35", performance: { spend: 0, purchases: 0, value: 0 } };
    const reviewed = buildCampaignReview({ ...report, campaigns: [sales, paused, traffic, high, atGoal, unavailable, zero] }, [
        ...groups, { campaign: { id: "30", accountId: "1", name: "One" }, ad: null, orders: 1, value: 1 }
    ]).campaigns;
    assert.deepEqual(buildActionBrief(reviewed, 3).map(item => [item.kind, item.item.campaign.id]), [
        ["active-sales", "32"], ["traffic", "31"], ["paused-example", "30"]
    ]);
    assert.throws(() => buildActionBrief(reviewed, 0));
    assert.deepEqual(buildActionBrief(buildCampaignReview({ ...report, campaigns: [paused] }, null).campaigns, 3), []);
});
