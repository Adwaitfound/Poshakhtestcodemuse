import { test } from "node:test";
import assert from "node:assert/strict";
import { fetchIndiaHistory, fetchScenarioAccount, previousPeriod } from "../../../src/ads/lib/scenarios.ts";
import { historicalScenario } from "../../../src/ads/lib/scenario-math.ts";
import { reportingPeriod } from "../../../src/ads/lib/reporting.ts";
const config = { token: "fixture-token", version: "v99.0", ids: ["1", "2", "3"] };
const period = { since: "2026-10-14", until: "2026-11-12" };
const previous = { since: "2026-09-14", until: "2026-10-13" };
const json = (value, status = 200) => new Response(JSON.stringify(value), { status });
const purchase = (value) => [{ action_type: "offsite_conversion.fb_pixel_purchase", value }, { action_type: "purchase", value: "999" }];
const first = { period, spend: 1000, purchases: 20, value: 1500 };
const second = { period: previous, spend: 2000, purchases: 40, value: 6000 };
test("periods are adjacent complete 30-day windows across leap and year boundaries", () => {
    assert.deepEqual(previousPeriod(period), previous);
    assert.deepEqual(previousPeriod(reportingPeriod(new Date("2024-03-01T12:00:00Z"))), { since: "2024-01-01", until: "2024-01-30" });
    assert.deepEqual(previousPeriod(reportingPeriod(new Date("2026-01-01T12:00:00Z"))), { since: "2025-11-02", until: "2025-12-01" });
});
test("India historical data uses scoped safe GETs and never sums overlapping action types", async () => {
    const fetcher = async (input, init) => {
        const url = new URL(String(input));
        assert.equal(url.hostname, "graph.facebook.com");
        assert.equal(url.pathname, "/v99.0/act_1/insights");
        assert.ok(!url.toString().includes("fixture-token"));
        assert.equal(init?.method, undefined);
        assert.equal(init?.cache, "no-store");
        assert.equal(init?.redirect, "error");
        assert.equal(new Headers(init?.headers).get("Authorization"), "Bearer fixture-token");
        assert.equal(url.searchParams.get("breakdowns"), "country");
        assert.equal(url.searchParams.get("level"), "account");
        assert.deepEqual(JSON.parse(url.searchParams.get("time_range")), period);
        assert.deepEqual(JSON.parse(url.searchParams.get("action_attribution_windows")), ["7d_click", "1d_view"]);
        assert.equal(url.searchParams.get("action_report_time"), "impression");
        return json({ data: [
                { country: "US", spend: "100", actions: purchase("900"), action_values: purchase("900") },
                { country: "IN", spend: "1000", actions: purchase("20"), action_values: purchase("1500") }
            ] });
    };
    assert.deepEqual(await fetchIndiaHistory(config, "1", period, fetcher), first);
    await assert.rejects(fetchIndiaHistory(config, "9", period, fetcher), /allowlist/);
});
test("missing India, purchase actions, duplicate rows and provider errors are explicit", async () => {
    await assert.rejects(fetchIndiaHistory(config, "1", period, async () => json({ data: [] })), /no India/);
    const missing = await fetchIndiaHistory(config, "1", period, async () => json({ data: [{ country: "IN", spend: "10" }] }));
    assert.equal(missing.purchases, null);
    assert.equal(missing.value, null);
    await assert.rejects(fetchIndiaHistory(config, "1", period, async () => json({ data: [{ country: "IN" }, { country: "IN" }] })), /duplicate/);
    await assert.rejects(fetchIndiaHistory(config, "1", period, async () => json({ private: "secret" }, 403)), error => error instanceof Error && error.message.includes("403") && !error.message.includes("secret"));
    await assert.rejects(fetchScenarioAccount(config, "1", async () => json({ id: "act_2" })), /different account/);
});
test("scenario math uses both historical rates and rejects sparse, incomplete or invalid data", () => {
    assert.deepEqual(historicalScenario([first, second], 1000), { minValue: 1500, maxValue: 3000, minPurchases: 20, maxPurchases: 20 });
    assert.equal(historicalScenario([first], 1000), null);
    assert.equal(historicalScenario([first, { ...second, purchases: 19 }], 1000), null);
    assert.equal(historicalScenario([first, { ...second, purchases: null }], 1000), null);
    assert.equal(historicalScenario([first, { ...second, value: null }], 1000), null);
    assert.equal(historicalScenario([first, { ...second, spend: 0 }], 1000), null);
    assert.equal(historicalScenario([first, second], 0), null);
    assert.equal(historicalScenario([first, second], Infinity), null);
});
