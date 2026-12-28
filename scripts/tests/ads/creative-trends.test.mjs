import { test } from "node:test";
import assert from "node:assert/strict";
import { assembleAccountTrend, assembleCreativeEvidence, fetchCreativeTrendReport, percentChange, previousEqualPeriod, totalCreativeMetrics } from "../../../src/ads/lib/creative-trends.ts";
const period = { since: "2026-10-25", until: "2026-11-07" };
const ads = [{ id: "10", name: "Blue ad", effective_status: "ACTIVE", campaign_id: "20", campaign: { name: "Campaign" },
        creative: { id: "30", name: "Blue creative", thumbnail_url: "https://scontent.fbcdn.net/image.jpg" } }];
const daily = [
    { ad_id: "10", date_start: "2026-10-25", date_stop: "2026-10-25", spend: "10", impressions: "100", reach: "80", frequency: "1.25",
        actions: [], action_values: [] },
    { ad_id: "10", date_start: "2026-11-07", date_stop: "2026-11-07", spend: "20", impressions: "200", reach: "150", frequency: "1.4",
        actions: [{ action_type: "offsite_conversion.fb_pixel_purchase", value: "2" }],
        action_values: [{ action_type: "offsite_conversion.fb_pixel_purchase", value: "100" }] }
];
test("creative evidence preserves names, safe previews, missing metrics and daily gaps", () => {
    const rows = assembleCreativeEvidence(ads, daily, period);
    assert.equal(rows[0]?.creativeName, "Blue creative");
    assert.equal(rows[0]?.thumbnail, "https://scontent.fbcdn.net/image.jpg");
    assert.deepEqual(rows[0]?.days.map(day => day.date), ["2026-10-25", "2026-11-07"]);
    assert.equal(rows[0]?.days[0]?.purchases, 0);
    assert.equal(rows[0]?.days[1]?.purchases, 2);
    assert.equal(totalCreativeMetrics(rows[0].days)?.roas, 100 / 30);
    const missing = assembleCreativeEvidence(ads, [{ ...daily[0], actions: undefined, action_values: undefined }], period)[0];
    assert.equal(missing.days[0]?.purchases, null);
    assert.equal(totalCreativeMetrics(missing.days)?.purchases, null);
    const unsafe = assembleCreativeEvidence([{ ...ads[0], creative: { id: "30", name: "x", thumbnail_url: "https://evil.example/x" } }], [], period);
    assert.equal(unsafe[0]?.thumbnail, null);
});
test("account trends reject duplicate and out-of-range days and never fill missing days as zeros", () => {
    const rows = assembleAccountTrend(daily, period);
    assert.equal(rows.length, 2);
    assert.equal(rows[0]?.purchases, 0);
    assert.throws(() => assembleAccountTrend([daily[0], daily[0]], period), /duplicate/);
    assert.throws(() => assembleAccountTrend([{ ...daily[0], date_start: "2026-11-08", date_stop: "2026-11-08" }], period), /trend date/);
    assert.equal(assembleAccountTrend([], period).length, 0);
});
test("equal-period comparison uses non-overlapping dates and never averages ratios", () => {
    assert.deepEqual(previousEqualPeriod({ since: "2024-03-01", until: "2024-03-14" }), { since: "2024-02-16", until: "2024-02-29" });
    assert.equal(percentChange(30, 20), 50);
    assert.equal(percentChange(10, 0), null);
    assert.throws(() => previousEqualPeriod({ since: "2026-01-01", until: "2026-04-01" }), /1-90/);
    const total = totalCreativeMetrics([
        { date: "2026-10-01", spend: 10, purchases: 1, value: 100, impressions: 1, reach: 1, frequency: 1 },
        { date: "2026-10-02", spend: 90, purchases: 9, value: 90, impressions: 1, reach: 1, frequency: 1 }
    ]);
    assert.equal(total?.roas, 1.9);
});
test("duplicate daily ad rows and unsafe metric data fail without partial evidence", () => {
    assert.throws(() => assembleCreativeEvidence(ads, [daily[0], daily[0]], period), /duplicate/);
    assert.throws(() => assembleCreativeEvidence(ads, [{ ...daily[0], spend: "-1" }], period), /invalid number/);
    assert.throws(() => assembleCreativeEvidence(ads, [{ ...daily[0], actions: [
                { action_type: "offsite_conversion.fb_pixel_purchase", value: "1" },
                { action_type: "offsite_conversion.fb_pixel_purchase", value: "2" }
            ] }], period), /duplicate purchase/);
});
test("creative report uses allowlisted read-only account/ad insights and equal prior periods", async () => {
    const config = { token: "fixture", version: "v27.0", ids: ["3802939053359868"] };
    const calls = [];
    const report = await fetchCreativeTrendReport(config, config.ids[0], period, async (input, init) => {
        const url = new URL(String(input));
        calls.push(url);
        assert.equal(init?.method, undefined);
        assert.equal(url.searchParams.has("access_token"), false);
        assert.ok(new Headers(init?.headers).get("authorization"));
        if (url.pathname.endsWith("/act_3802939053359868"))
            return Response.json({
                id: "act_3802939053359868", name: "Primary account", currency: "INR", timezone_name: "Asia/Kolkata", account_status: 1
            });
        if (url.pathname.endsWith("/ads"))
            return Response.json({ data: ads });
        if (url.searchParams.get("level") === "account")
            return Response.json({
                data: url.searchParams.has("time_increment") ? [] : [{ spend: "0", actions: [], action_values: [] }]
            });
        assert.equal(url.searchParams.get("time_increment"), "1");
        const range = JSON.parse(url.searchParams.get("time_range"));
        assert.deepEqual(JSON.parse(url.searchParams.get("action_attribution_windows")), ["7d_click", "1d_view"]);
        assert.equal(url.searchParams.get("action_report_time"), "impression");
        if (url.searchParams.get("level") === "ad")
            return Response.json({ data: range.since === period.since ? daily : [] });
        return Response.json({ data: [] });
    });
    assert.equal(report.accountName, "Primary account");
    assert.equal(report.currency, "INR");
    assert.deepEqual(report.previous, { since: "2026-10-11", until: "2026-10-24" });
    assert.equal(report.rows.length, 1);
    assert.equal(report.accountDays.length, 0);
    assert.equal(calls.filter(url => url.pathname.endsWith("/insights")).length, 5);
    await assert.rejects(fetchCreativeTrendReport(config, "325761860503286", period, async () => {
        throw new Error("Must not call");
    }), /allowlist/);
});
