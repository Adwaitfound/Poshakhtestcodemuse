import { test } from "node:test";
import assert from "node:assert/strict";
import { findGrowthOpportunities, fetchGrowthOpportunities } from "../../../src/ads/lib/growth-opportunities.ts";
const report = {
    accountId: "1", accountName: "Test", currency: "INR", timezone: "Asia/Kolkata",
    unmatchedAds: 0, unmatchedAdInsights: 0, unmatchedCampaignInsights: 0,
    campaigns: [{ id: "10", name: "Sales", status: "ACTIVE", objective: "OUTCOME_SALES",
            performance: { spend: 100, purchases: 20, value: 300 },
            ads: [{ id: "20", name: "Ad", status: "ACTIVE", campaignId: "10", creative: null,
                    performance: { spend: 100, purchases: 20, value: 300 } }] }]
};
const actions = (carts, purchases) => [
    { action_type: "offsite_conversion.fb_pixel_add_to_cart", value: String(carts) },
    { action_type: "offsite_conversion.fb_pixel_purchase", value: String(purchases) }
];
test("reports separate cart and scale review screens at their exact thresholds", () => {
    const items = findGrowthOpportunities(report, [{ ad_id: "20", actions: actions(100, 20) }]);
    assert.deepEqual(items.map(item => item.kind), ["cart-review", "scale-review"]);
    assert.equal(items[0]?.carts, 100);
    assert.equal(items[1]?.roas, 3);
    assert.deepEqual(findGrowthOpportunities(report, [{ ad_id: "20", actions: actions(99, 20) }]).map(i => i.kind), ["scale-review"]);
});
test("does not interpret missing actions as zero, or select paused ads for scaling", () => {
    assert.deepEqual(findGrowthOpportunities(report, [{ ad_id: "20" }]), []);
    const paused = { ...report, campaigns: report.campaigns.map(c => ({ ...c, status: "PAUSED" })) };
    assert.deepEqual(findGrowthOpportunities(paused, [{ ad_id: "20", actions: actions(100, 20) }]).map(i => i.kind), ["cart-review"]);
});
test("scale screen requires active sales ad, 20 purchases and 3x ROAS", () => {
    const withPerformance = (purchases, value) => ({
        ...report, campaigns: report.campaigns.map(c => ({ ...c,
            ads: c.ads.map(ad => ({ ...ad, performance: { spend: 100, purchases, value } })) }))
    });
    assert.equal(findGrowthOpportunities(withPerformance(19, 300), [{ ad_id: "20", actions: actions(1, 19) }]).length, 0);
    assert.equal(findGrowthOpportunities(withPerformance(20, 299), [{ ad_id: "20", actions: actions(1, 20) }]).length, 0);
    const traffic = { ...report, campaigns: report.campaigns.map(c => ({ ...c, objective: "OUTCOME_TRAFFIC" })) };
    assert.equal(findGrowthOpportunities(traffic, [{ ad_id: "20", actions: actions(100, 20) }]).length, 0);
});
test("refuses mismatched, duplicate, malformed and changing metrics", () => {
    assert.throws(() => findGrowthOpportunities({ ...report, unmatchedAds: 1 }, []), /unmatched/);
    assert.throws(() => findGrowthOpportunities(report, [{ ad_id: "99", actions: [] }]), /without matching ads/);
    assert.throws(() => findGrowthOpportunities(report, [{ ad_id: "20" }, { ad_id: "20" }]), /duplicate/);
    assert.throws(() => findGrowthOpportunities(report, [{ ad_id: "20", actions: actions(50, 19) }]), /changed/);
    assert.throws(() => findGrowthOpportunities(report, [{ ad_id: "20", actions: [...actions(50, 20), actions(1, 1)[0]] }]), /duplicate funnel/);
});
test("fetches read-only complete report with matching attribution", async () => {
    const period = { since: "2026-10-01", until: "2026-10-30" };
    const calls = [];
    const fetcher = async (input) => {
        const url = new URL(String(input));
        calls.push(url.pathname);
        if (url.pathname.endsWith("/campaigns"))
            return Response.json({ data: [{ id: "10", name: "Sales", effective_status: "ACTIVE", objective: "OUTCOME_SALES" }] });
        if (url.pathname.endsWith("/ads"))
            return Response.json({ data: [{ id: "20", name: "Ad", campaign_id: "10", effective_status: "ACTIVE" }] });
        if (url.pathname.endsWith("/insights")) {
            assert.deepEqual(JSON.parse(url.searchParams.get("time_range")), period);
            assert.equal(url.searchParams.get("action_report_time"), "impression");
            const campaign = url.searchParams.get("level") === "campaign";
            return Response.json({ data: [{ [campaign ? "campaign_id" : "ad_id"]: campaign ? "10" : "20", spend: "100", actions: actions(100, 20),
                        action_values: [{ action_type: "offsite_conversion.fb_pixel_purchase", value: "300" }] }] });
        }
        return Response.json({ id: "act_1", name: "Test", currency: "INR", timezone_name: "Asia/Kolkata" });
    };
    const result = await fetchGrowthOpportunities({ token: "fixture", version: "v27.0", ids: ["1"] }, "1", period, fetcher);
    assert.equal(result.opportunities.length, 2);
    assert.equal(calls.filter(path => path.endsWith("/insights")).length, 3);
});
