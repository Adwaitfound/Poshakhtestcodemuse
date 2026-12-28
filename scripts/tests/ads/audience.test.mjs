import { test } from "node:test";
import assert from "node:assert/strict";
import { fetchAudience } from "../../../src/ads/lib/audience.ts";
const config = { token: "fixture-token", version: "v99.0", ids: ["1", "2", "3"] };
const period = { since: "2026-10-14", until: "2026-11-12" };
const account = { id: "act_1", name: "Fixture", currency: "INR", timezone_name: "Asia/Kolkata" };
const json = (value, status = 200) => new Response(JSON.stringify(value), { status });
const purchase = (value) => [{ action_type: "offsite_conversion.fb_pixel_purchase", value }, { action_type: "purchase", value: "999" }];
async function fixture(input, init) {
    const url = new URL(String(input));
    assert.equal(url.hostname, "graph.facebook.com");
    assert.ok(!url.toString().includes("fixture-token"));
    assert.equal(init?.method, undefined);
    assert.equal(init?.cache, "no-store");
    assert.equal(init?.redirect, "error");
    assert.equal(new Headers(init?.headers).get("Authorization"), "Bearer fixture-token");
    if (url.pathname.endsWith("/act_1"))
        return json(account);
    if (url.pathname.endsWith("/10"))
        return json({ id: "10", name: "Example", account_id: "1" });
    assert.equal(url.pathname, "/v99.0/act_1/insights");
    assert.deepEqual(JSON.parse(url.searchParams.get("time_range")), period);
    assert.deepEqual(JSON.parse(url.searchParams.get("action_attribution_windows")), ["7d_click", "1d_view"]);
    assert.equal(url.searchParams.get("action_report_time"), "impression");
    const breakdown = url.searchParams.get("breakdowns");
    const dimensions = breakdown === "age,gender" ? { age: "25-34", gender: "female" }
        : breakdown === "country" ? { country: "IN" } : { country: "IN", region: "Maharashtra" };
    const campaign = url.searchParams.get("level") === "campaign";
    if (campaign) {
        assert.deepEqual(JSON.parse(url.searchParams.get("filtering")), [{ field: "campaign.id", operator: "EQUAL", value: "10" }]);
    }
    return json({ data: [{ ...dimensions, ...(campaign ? { campaign_id: "10" } : {}), impressions: "1000", spend: "100", actions: purchase("2"), action_values: purchase("300") }] });
}
test("account and campaign audience reports use scoped read-only attribution and website-only actions", async () => {
    const accountReport = await fetchAudience(config, "1", null, period, fixture);
    assert.equal(accountReport.campaign, null);
    assert.equal(accountReport.ageGender.status, "connected");
    if (accountReport.ageGender.status !== "connected")
        throw new Error("Missing test report.");
    assert.deepEqual(accountReport.ageGender.rows[0], {
        dimensions: ["25-34", "female"], impressions: 1000, spend: 100, purchases: 2, value: 300
    });
    const campaignReport = await fetchAudience(config, "1", "10", period, fixture);
    assert.deepEqual(campaignReport.campaign, { id: "10", name: "Example" });
    assert.equal(campaignReport.country.status, "connected");
    assert.equal(campaignReport.region.status, "connected");
    if (campaignReport.region.status !== "connected")
        throw new Error("Missing region report.");
    assert.equal(campaignReport.region.rows[0]?.purchases, null);
    assert.equal(campaignReport.region.rows[0]?.value, null);
});
test("a breakdown without website purchase actions reports unavailable metrics, not zero", async () => {
    const mock = async (input, init) => {
        const url = new URL(String(input));
        if (!url.pathname.endsWith("/insights"))
            return fixture(input, init);
        return json({ data: [{ age: "25-34", gender: "female", country: "IN", region: "Maharashtra", impressions: "100", spend: "10" }] });
    };
    const report = await fetchAudience(config, "1", null, period, mock);
    assert.equal(report.ageGender.status, "connected");
    if (report.ageGender.status !== "connected")
        throw new Error("Missing age report.");
    assert.equal(report.ageGender.rows[0]?.purchases, null);
    assert.equal(report.ageGender.rows[0]?.value, null);
});
test("invalid account, campaign IDs and cross-account campaigns are rejected before insight requests", async () => {
    let calls = 0;
    const mock = async (input, init) => { calls++; return fixture(input, init); };
    await assert.rejects(fetchAudience(config, "4", null, period, mock), /allowlist/);
    await assert.rejects(fetchAudience(config, "1", "../evil", period, mock), /Invalid campaign/);
    assert.equal(calls, 0);
    const wrongAccount = async (input, init) => {
        if (new URL(String(input)).pathname.endsWith("/10"))
            return json({ id: "10", name: "Other", account_id: "2" });
        return fixture(input, init);
    };
    await assert.rejects(fetchAudience(config, "1", "10", period, wrongAccount), /does not belong/);
});
test("section errors, empty results and malformed or mismatched rows do not look like zero data", async () => {
    const mock = async (input, init) => {
        const url = new URL(String(input));
        if (!url.pathname.endsWith("/insights"))
            return fixture(input, init);
        if (url.searchParams.get("breakdowns") === "country")
            return json({ private: "provider secret" }, 403);
        if (url.searchParams.get("breakdowns") === "country,region")
            return json({ data: [] });
        return json({ data: [{ campaign_id: "99", age: "25-34", gender: "female", spend: "1", impressions: "10" }] });
    };
    const report = await fetchAudience(config, "1", "10", period, mock);
    assert.equal(report.ageGender.status, "error");
    if (report.ageGender.status === "error")
        assert.match(report.ageGender.message, /different campaign/);
    assert.equal(report.country.status, "error");
    if (report.country.status === "error") {
        assert.match(report.country.message, /403/);
        assert.doesNotMatch(report.country.message, /provider secret/);
    }
    assert.deepEqual(report.region, { status: "connected", rows: [] });
});
test("audience pagination follows only cursors and fails explicitly on loops", async () => {
    const mock = async (input, init) => {
        const url = new URL(String(input));
        if (!url.pathname.endsWith("/insights"))
            return fixture(input, init);
        if (url.searchParams.get("breakdowns") !== "age,gender")
            return json({ data: [] });
        return json({ data: [], paging: { next: "https://unsafe.example", cursors: { after: "same" } } });
    };
    const report = await fetchAudience(config, "1", null, period, mock);
    assert.equal(report.ageGender.status, "error");
    if (report.ageGender.status === "error")
        assert.match(report.ageGender.message, /repeated pagination cursor/);
    assert.deepEqual(report.country, { status: "connected", rows: [] });
});
