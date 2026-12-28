import { test } from "node:test";
import assert from "node:assert/strict";
import { assembleGrowthEvidence, assessGrowth, carryGrowthBenchmark, fetchGrowthEvidence, growthWindows } from "../../../src/ads/lib/test-scale.ts";
import { buildAudienceTest, initialLabPlan, readLabPlan } from "../../../src/ads/lib/audience-lab.ts";
const now = new Date("2026-11-15T12:00:00Z"), account = "1556543769812764";
const config = { token: "fixture-secret", version: "v27.0", ids: [account] };
const campaigns = [{ id: "1", name: "Sales campaign", objective: "OUTCOME_SALES", effective_status: "ACTIVE" }];
const adsets = [{ id: "2", name: "India broad", campaign_id: "1", effective_status: "ACTIVE", daily_budget: "500000" }];
const ads = [{ id: "3", name: "Pichwai video", campaign_id: "1", adset_id: "2", effective_status: "ACTIVE", creative: { id: "4", name: "Pichwai creative" } }];
const daily = (date, spend, purchases, value) => ({
    ad_id: "3", campaign_id: "1", adset_id: "2", date_start: date, date_stop: date, spend: String(spend),
    actions: [{ action_type: "offsite_conversion.fb_pixel_purchase", value: String(purchases) },
        { action_type: "purchase", value: "1000" }, { action_type: "offsite_conversion.fb_pixel_add_to_cart", value: "20" }],
    action_values: [{ action_type: "offsite_conversion.fb_pixel_purchase", value: String(value) }]
});
function evidence() {
    return assembleGrowthEvidence(account, "PoshakhINR", campaigns, adsets, ads, [daily("2026-11-14", 10000, 10, 25000), daily("2026-11-07", 5000, 10, 12500), daily("2026-10-20", 5000, 5, 12500)], now);
}
const rules = { breakEvenRoas: 2, minimumPurchases: 20, trackingConfirmed: true };
test("windows use completed UTC-calendar dates and non-overlapping equal weeks", () => {
    assert.deepEqual(growthWindows(now), {
        recent: { since: "2026-11-08", until: "2026-11-14" },
        previous: { since: "2026-11-01", until: "2026-11-07" },
        month: { since: "2026-10-16", until: "2026-11-14" }
    });
    assert.deepEqual(growthWindows(new Date("2026-01-01T00:00:00Z")).month, { since: "2025-12-02", until: "2025-12-31" });
});
test("aggregates campaign, ad-set and ad from daily spend/value, avoiding averaged ROAS and double-counted purchases", () => {
    const result = evidence();
    assert.equal(result.entities.length, 3);
    for (const entity of result.entities) {
        assert.equal(entity.month.spend, 20000);
        assert.equal(entity.month.purchases, 25);
        assert.equal(entity.month.roas, 2.5);
        assert.equal(entity.month.cpa, 800);
        assert.equal(entity.recent.purchases, 10);
        assert.equal(entity.previous.purchases, 10);
    }
    assert.equal(result.entities.find(entity => entity.level === "adset")?.dailyBudget, 5000);
    assert.equal(result.entities.find(entity => entity.level === "ad")?.dailyBudget, null);
    assert.ok(!JSON.stringify(result).includes("fixture-secret"));
});
test("requires complete exact metadata and daily identities/dates without partial recommendations", () => {
    for (const rows of [
        [daily("2026-11-14", 10, 1, 20), daily("2026-11-14", 10, 1, 20)],
        [{ ...daily("2026-11-14", 10, 1, 20), ad_id: "999" }],
        [{ ...daily("2026-11-14", 10, 1, 20), adset_id: "999" }],
        [daily("2026-11-15", 10, 1, 20)], [daily("2026-10-15", 10, 1, 20)],
        [{ ...daily("2026-11-14", 10, 1, 20), date_stop: "2026-11-15" }]
    ])
        assert.throws(() => assembleGrowthEvidence(account, "Test", campaigns, adsets, ads, rows, now));
    assert.throws(() => assembleGrowthEvidence(account, "Test", campaigns, [], ads, [], now));
    assert.throws(() => assembleGrowthEvidence(account, "Test", [], adsets, ads, [], now));
});
test("scale review is gated by active status, tracking, economics, volume and repeated windows", () => {
    const entity = evidence().entities[0];
    assert.equal(assessGrowth(entity, rules).direction, "Review a controlled scaling test");
    assert.equal(assessGrowth(entity, { ...rules, trackingConfirmed: false }).direction, "Validate before scaling");
    assert.equal(assessGrowth(entity, { ...rules, breakEvenRoas: null }).direction, "Validate before scaling");
    assert.equal(assessGrowth({ ...entity, status: "PAUSED" }, rules).direction, "Historical benchmark only");
    assert.equal(assessGrowth(entity, { ...rules, minimumPurchases: 30 }).direction, "Hold / gather evidence");
    assert.equal(assessGrowth({ ...entity, previous: { ...entity.previous, purchases: 4 } }, rules).direction, "Hold / gather evidence");
    assert.equal(assessGrowth({ ...entity, month: { ...entity.month, roas: 1.5 } }, rules).direction, "Hold / verify repeatability");
    assert.equal(assessGrowth(entity, { ...rules, breakEvenRoas: 3 }).direction, "Investigate economics");
    const declining = { ...entity, recent: { ...entity.recent, roas: 1.99 } };
    assert.equal(assessGrowth(declining, rules).direction, "Investigate performance decline");
    assert.ok(assessGrowth(entity, rules).missing.some(item => item.includes("Frequency")));
    assert.throws(() => assessGrowth(entity, { ...rules, minimumPurchases: 1 }));
});
test("new scheduled objects, missing recent delivery and cart-heavy signals are not scale endorsements", () => {
    const empty = assembleGrowthEvidence(account, "Test", campaigns, adsets, ads, [], now).entities[0];
    assert.equal(assessGrowth(empty, rules).direction, "Not delivering / no reported spend");
    const historical = assembleGrowthEvidence(account, "Test", campaigns, adsets, ads, [daily("2026-10-20", 500, 1, 3000)], now).entities[0];
    assert.equal(assessGrowth(historical, rules).direction, "Investigate delivery");
    const cart = { ...historical, month: { ...historical.month, carts: 50 } };
    assert.equal(assessGrowth(cart, rules).cartGap, true);
});
test("carry ad benchmark is explicit, dated and account-labelled, preserves budgets, and recalibrates test model", () => {
    const report = evidence(), ad = report.entities.find(entity => entity.level === "ad");
    const before = JSON.stringify(initialLabPlan);
    const plan = carryGrowthBenchmark(initialLabPlan, report, ad, 1);
    assert.equal(JSON.stringify(initialLabPlan), before);
    assert.equal(plan.daily, initialLabPlan.daily);
    assert.equal(plan.account, initialLabPlan.account);
    assert.deepEqual(plan.products, initialLabPlan.products);
    assert.equal(plan.creatives[0], initialLabPlan.creatives[0]);
    assert.match(plan.creatives[1], /source 1556543769812764.*ad 3.*creative 4/);
    assert.equal(plan.reference?.cpa, 800);
    assert.equal(buildAudienceTest(plan).requiredDaily, Math.ceil(10 * 10 * 800 / 7));
    assert.deepEqual(readLabPlan(JSON.parse(JSON.stringify(plan))), plan);
    assert.throws(() => carryGrowthBenchmark(initialLabPlan, report, report.entities[0], 0));
    assert.throws(() => carryGrowthBenchmark(initialLabPlan, report, ad, 3));
    assert.throws(() => carryGrowthBenchmark(initialLabPlan, report, { ...ad, month: { ...ad.month, purchases: 1 } }, 0));
    assert.throws(() => readLabPlan({ ...plan, reference: { ...plan.reference, cpa: -1 } }));
    assert.throws(() => readLabPlan({ ...plan, reference: { ...plan.reference, period: { since: "2026-11-99", until: "2026-11-14" } } }));
    const legacy = { ...initialLabPlan, cells: undefined, activeBatchKeys: undefined };
    assert.equal(carryGrowthBenchmark(legacy, report, ad, 0).cells?.length, 10);
});
test("fetches one complete daily report with sequential inventory reads using GET only", async () => {
    const calls = [];
    const fetcher = async (input, init) => {
        assert.notEqual(init?.method, "POST");
        const url = new URL(String(input)), path = url.pathname.replace("/v27.0/", "");
        calls.push(path);
        if (path === `act_${account}`)
            return Response.json({ id: path, name: "PoshakhINR", currency: "INR", timezone_name: "Asia/Kolkata" });
        if (path.endsWith("/campaigns"))
            return Response.json({ data: campaigns });
        if (path.endsWith("/adsets"))
            return Response.json({ data: adsets });
        if (path.endsWith("/ads"))
            return Response.json({ data: ads });
        assert.ok(path.endsWith("/insights"));
        assert.equal(url.searchParams.get("level"), "ad");
        assert.equal(url.searchParams.get("time_increment"), "1");
        return Response.json({ data: [daily("2026-11-14", 1000, 5, 2000)] });
    };
    assert.equal((await fetchGrowthEvidence(config, account, fetcher, now)).entities.length, 3);
    assert.deepEqual(calls, [`act_${account}`, `act_${account}/campaigns`, `act_${account}/adsets`, `act_${account}/ads`, `act_${account}/insights`]);
});
test("failure or denied account does not return a partial success or retry", async () => {
    let calls = 0;
    const fetcher = async () => {
        calls++;
        return Response.json({ error: { code: 190, error_subcode: 463, message: "private-token-do-not-display" } }, { status: 401 });
    };
    await assert.rejects(fetchGrowthEvidence(config, "999", fetcher, now));
    assert.equal(calls, 0);
    await assert.rejects(fetchGrowthEvidence(config, account, fetcher, now), error => error instanceof Error && /190.*463/.test(error.message) && !error.message.includes("private-token"));
    assert.equal(calls, 1);
});
test("wrong account metadata and downstream errors fail the whole report", async () => {
    for (const currency of ["INR", "USD"]) {
        let calls = 0;
        const fetcher = async () => {
            calls++;
            return calls === 1 ? Response.json({ id: `act_${account}`, name: "Test", currency, timezone_name: "Asia/Kolkata" })
                : Response.json({ error: { message: "private-message" } }, { status: 500 });
        };
        await assert.rejects(fetchGrowthEvidence(config, account, fetcher, now));
        assert.equal(calls, currency === "USD" ? 1 : 2);
    }
});
