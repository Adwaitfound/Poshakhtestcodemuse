import { test } from "node:test";
import assert from "node:assert/strict";
import { fetchExplorer } from "../../../src/ads/lib/explorer.ts";
import { addCreativeReference, initialPlan } from "../../../src/ads/lib/planner.ts";
const config = { token: "fixture-token", version: "v99.0", ids: ["1", "2", "3"] };
const period = { since: "2026-10-14", until: "2026-11-12" };
const response = (data, status = 200) => new Response(JSON.stringify(data), { status });
const account = { id: "act_1", name: "Fixture", currency: "INR", timezone_name: "Asia/Kolkata" };
const campaign = { id: "10", name: "Campaign", effective_status: "ACTIVE", objective: "OUTCOME_SALES" };
const ad = { id: "20", campaign_id: "10", name: "Ad", effective_status: "ACTIVE",
    creative: { id: "30", video_id: "40", body: "Example", thumbnail_url: "https://scontent.fbcdn.net/sample.jpg" } };
const action = (value) => [{ action_type: "offsite_conversion.fb_pixel_purchase", value }];
test("explorer uses read-only allowlisted requests, explicit attribution and cursor pagination", async () => {
    const calls = [];
    const mock = async (input, init) => {
        const url = new URL(String(input));
        calls.push(url.toString());
        assert.equal(init?.method, undefined);
        assert.equal(init?.cache, "no-store");
        assert.equal(init?.redirect, "error");
        assert.equal(new Headers(init?.headers).get("Authorization"), "Bearer fixture-token");
        assert.ok(!url.toString().includes("fixture-token"));
        if (url.pathname.endsWith("/campaigns")) {
            assert.match(url.searchParams.get("filtering") ?? "", /ARCHIVED/);
            return url.searchParams.has("after")
                ? response({ data: [{ ...campaign, id: "11", name: "No activity" }] })
                : response({ data: [campaign], paging: { next: "https://untrusted.invalid", cursors: { after: "cursor1" } } });
        }
        if (url.pathname.endsWith("/ads"))
            return response({ data: [ad] });
        if (url.pathname.endsWith("/insights")) {
            assert.equal(url.searchParams.get("action_report_time"), "impression");
            assert.deepEqual(JSON.parse(url.searchParams.get("action_attribution_windows")), ["7d_click", "1d_view"]);
            assert.deepEqual(JSON.parse(url.searchParams.get("time_range")), period);
            return response({ data: url.searchParams.get("level") === "campaign"
                    ? [{ campaign_id: "10", spend: "100", actions: action("2"), action_values: action("300") }]
                    : [{ ad_id: "20", spend: "50" }] });
        }
        return response(account);
    };
    const result = await fetchExplorer(config, "1", period, mock);
    assert.equal(calls.length, 6);
    assert.ok(calls.every(call => new URL(call).hostname === "graph.facebook.com"));
    const first = result.campaigns[0];
    const second = result.campaigns[1];
    assert.ok(first && second && first.ads[0]);
    assert.deepEqual(first.performance, { spend: 100, purchases: 2, value: 300 });
    assert.deepEqual(first.ads[0].performance, { spend: 50, purchases: 0, value: 0 });
    assert.equal(first.ads[0].creative?.thumbnail, "https://scontent.fbcdn.net/sample.jpg");
    assert.equal(second.performance, null);
    await assert.rejects(fetchExplorer(config, "4", period, mock), /allowlist/);
});
test("unmatched items are counted and unsafe thumbnail URLs are not exposed", async () => {
    const mock = async (input) => {
        const url = new URL(String(input));
        if (url.pathname.endsWith("/campaigns"))
            return response({ data: [campaign] });
        if (url.pathname.endsWith("/ads"))
            return response({ data: [
                    { ...ad, creative: { id: "30", thumbnail_url: "https://scontent.fbcdn.net/img?access_token=secret" } },
                    { ...ad, id: "21", campaign_id: "99", creative: null }
                ] });
        if (url.pathname.endsWith("/insights"))
            return response({ data: url.searchParams.get("level") === "campaign"
                    ? [{ campaign_id: "99", spend: "1" }] : [{ ad_id: "98", spend: "1" }] });
        return response(account);
    };
    const result = await fetchExplorer(config, "1", period, mock);
    assert.ok(result.campaigns[0]?.ads[0]);
    assert.equal(result.campaigns[0].ads[0].creative?.thumbnail, null);
    assert.equal(result.unmatchedAds, 1);
    assert.equal(result.unmatchedCampaignInsights, 1);
    assert.equal(result.unmatchedAdInsights, 1);
});
test("pagination loops, excessive pages and provider failures are explicit", async () => {
    const mock = (loop) => async (input) => {
        const url = new URL(String(input));
        if (url.pathname.endsWith("/campaigns")) {
            const cursor = loop ? "same" : String(Number(url.searchParams.get("after") ?? "0") + 1);
            return response({ data: [], paging: { next: "present", cursors: { after: cursor } } });
        }
        if (url.pathname.endsWith("/ads") || url.pathname.endsWith("/insights"))
            return response({ data: [] });
        return response(account);
    };
    await assert.rejects(fetchExplorer(config, "1", period, mock(true)), /repeated pagination cursor/);
    await assert.rejects(fetchExplorer(config, "1", period, mock(false)), /20-page limit/);
    await assert.rejects(fetchExplorer(config, "1", period, async () => response({ secret: "do-not-show" }, 403)), error => error instanceof Error && error.message.includes("403") && !error.message.includes("do-not-show"));
});
test("adding a reference preserves notes, rejects invalid and oversized drafts, and avoids duplicates", () => {
    const original = { ...initialPlan, creativeNotes: "My existing notes" };
    const updated = addCreativeReference(original, "1", "10", "20");
    assert.equal(updated.creativeNotes, "My existing notes\nMeta account 1, campaign 10, ad 20");
    assert.equal(original.creativeNotes, "My existing notes");
    assert.equal(addCreativeReference(updated, "1", "10", "20"), updated);
    assert.throws(() => addCreativeReference(original, "1", "invalid", "20"), /Invalid/);
    assert.throws(() => addCreativeReference({ ...original, creativeNotes: "x".repeat(5000) }, "1", "10", "20"), /5,000/);
});
