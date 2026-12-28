import { test } from "node:test";
import assert from "node:assert/strict";
import { audienceThemes, buildAudienceTest, historicalCpa, initialLabPlan, independentLabPlan, rankAudienceResults, readLabPlan, validateTestDesign } from "../../../src/ads/lib/audience-lab.ts";
import { fetchTestResults, searchTestInterests } from "../../../src/ads/lib/audience-lab-meta.ts";
const account = "1556543769812764", config = { token: "fixture-private-token", version: "v27.0", ids: [account] };
const period = { since: "2026-10-15", until: "2026-10-21" };
const mapping = [{ key: "broad-25-34", id: "123" }, { key: "craft-25-34", id: "124" }];
const row = { key: mapping[0].key, id: "123", name: "Broad control", spend: 5000,
    purchases: 10, value: 10000, dailyBudget: 500, targeting: "{}", attribution: "[]", optimization: "OFFSITE_CONVERSIONS", campaign: "456" };
test("detailed hypotheses generate ten independent cells with shared three-product conditions", () => {
    assert.equal(audienceThemes.length, 24);
    const result = buildAudienceTest(initialLabPlan);
    assert.equal(result.cells.length, 10);
    assert.equal(new Set(result.cells.map(cell => cell.key)).size, 10);
    assert.equal(result.cells.filter(cell => cell.broad).length, 1);
    assert.equal(result.unresolved, 9);
    assert.equal(initialLabPlan.products.length, 3);
    assert.equal(initialLabPlan.creatives.length, 3);
    assert.equal(result.perCellDaily, 500);
    assert.equal(result.nominalTotal, 35000);
    assert.ok(Math.abs(result.modeledPurchasesPerCell - 2.63004855) < 0.0001);
    assert.equal(result.requiredDaily, Math.ceil(10 * 10 * historicalCpa / 7));
    assert.equal(result.screeningDaily, Math.ceil(10 * 5 * historicalCpa / 7));
    assert.ok(result.modeledDaysToTarget > 26);
});
test("same theme interests apply to both ages and control stays broad", () => {
    const plan = structuredClone(initialLabPlan);
    delete plan.cells;
    delete plan.activeBatchKeys;
    delete plan.testVariable;
    plan.interests.craft = [{ id: "42", name: "Handloom" }];
    const result = buildAudienceTest(plan);
    assert.equal(result.cells.filter(cell => cell.themeId === "craft" && cell.interests[0]?.id === "42").length, 2);
    assert.ok(result.cells.filter(cell => cell.broad).every(cell => cell.interests.length === 0));
});
test("rejects malformed or misleading saved plans and invalid budgets/ages", () => {
    for (const patch of [
        { version: 2 }, { account: "999" }, { products: ["one"] }, { creatives: ["one"] },
        { themes: ["broad", "craft", "ethnic"] }, { themes: ["broad", "craft", "craft", "cotton", "styling"] },
        { themes: ["craft", "ethnic", "cotton", "styling", "slow"] },
        { ages: [{ min: 25, max: 35 }, { min: 35, max: 54 }] },
        { ages: [{ min: 17, max: 24 }, { min: 25, max: 54 }] },
        { gender: "invalid" }, { daily: "NaN" }, { daily: "-1" }, { daily: "0" },
        { days: "1.5" }, { targetPurchases: "0" }, { breakEvenRoas: "NaN" },
        { interests: { unknown: [] } }, { interests: { broad: [{ id: "42", name: "bad control" }] } },
        { interests: { craft: [{ id: "not-an-id", name: "fake" }] } }
    ])
        assert.throws(() => readLabPlan({ ...initialLabPlan, ...patch }));
    assert.throws(() => buildAudienceTest({ ...initialLabPlan, daily: "0.01" }), /at least/);
    assert.deepEqual(readLabPlan(JSON.parse(JSON.stringify(initialLabPlan))), initialLabPlan);
});
test("budget arithmetic never allocates above total and thresholds remain illustrative", () => {
    const result = buildAudienceTest({ ...initialLabPlan, daily: "5000.09", days: "14", targetPurchases: "5" });
    assert.ok(result.allocatedDaily <= result.daily);
    assert.equal(result.perCellDaily, 500);
    assert.equal(result.nominalTotal, 70000);
    assert.equal(result.requiredDaily, Math.ceil(10 * 5 * historicalCpa / 14));
});
test("staged batches keep planned cells separate from current budget exposure", () => {
    const plan = independentLabPlan(structuredClone(initialLabPlan));
    plan.activeBatchKeys = plan.cells.slice(0, 2).map(cell => cell.key);
    const result = buildAudienceTest(plan);
    assert.equal(result.cells.length, 10);
    assert.equal(result.activeCells.length, 2);
    assert.equal(result.perCellDaily, 2500);
    assert.equal(result.allocatedDaily, 5000);
    assert.equal(result.nominalTotal, 35000);
    assert.equal(result.plannedDailyIfSimultaneous, 25000);
    assert.throws(() => readLabPlan({ ...plan, activeBatchKeys: [] }), /at least one/);
});
test("test-variable checks isolate audience, age and creative and block unsupported value rules", () => {
    const plan = independentLabPlan(structuredClone(initialLabPlan));
    const cells = plan.cells;
    const audience = validateTestDesign(cells.slice(0, 2), "audience");
    assert.equal(audience.ready, true);
    assert.equal(validateTestDesign(cells.slice(0, 1), "audience").ready, false);
    const agePair = [
        { ...cells[0], age: { min: 25, max: 34 } },
        { ...cells[0], key: "age-35-54", age: { min: 35, max: 54 } }
    ];
    assert.equal(validateTestDesign(agePair, "age").ready, true);
    assert.equal(validateTestDesign([{ ...agePair[1], themeId: "craft" }, agePair[0]], "age").ready, false);
    const creativePair = [
        { ...cells[1], creative: "Control" },
        { ...cells[1], key: "creative-b", creative: "Variant B" }
    ];
    assert.equal(validateTestDesign(creativePair, "creative").ready, true);
    assert.equal(validateTestDesign([cells[0], cells[1]], "creative").ready, false);
    const valueRule = validateTestDesign(cells.slice(0, 2), "value-rule");
    assert.equal(valueRule.ready, false);
    assert.match(valueRule.message, /unsupported/);
});
test("results do not promote one-sale high ROAS above evidence-qualified rows or invent profitability", () => {
    const ranked = rankAudienceResults([row, { ...row, id: "124", purchases: 1, spend: 10, value: 2000 }], 10, 2.5);
    assert.equal(ranked[0]?.id, "123");
    assert.equal(ranked[0]?.evidence, "Below entered break-even ROAS");
    assert.equal(ranked[1]?.evidence, "Insufficient purchases");
    assert.equal(rankAudienceResults([row], 10, null)[0]?.evidence, "Volume threshold met; profitability unknown");
    assert.equal(rankAudienceResults([row], 10, 1.5)[0]?.evidence, "Promising; validate before scaling");
    const zero = rankAudienceResults([{ ...row, spend: 0, purchases: 0, value: 0 }], 10, null)[0];
    assert.equal(zero?.roas, null);
    assert.equal(zero?.cpa, null);
    const missing = rankAudienceResults([{ ...row, spend: null, purchases: null, value: null }], 1, null)[0];
    assert.equal(missing?.roas, null);
    assert.equal(missing?.cpa, null);
    assert.equal(missing?.evidence, "Incomplete or unavailable metrics");
});
test("interest lookup uses approved account-scoped GET and returns real IDs only", async () => {
    let calls = 0;
    const fetcher = async (input, init) => {
        calls++;
        const url = new URL(String(input));
        assert.equal(url.pathname, `/v27.0/act_${account}/targetingsearch`);
        assert.equal(url.searchParams.get("limit_type"), "interests");
        assert.equal(url.searchParams.get("q"), "Handloom");
        assert.equal(url.searchParams.get("limit"), "25");
        assert.notEqual(init?.method, "POST");
        assert.equal(new Headers(init?.headers).get("Authorization"), `Bearer ${config.token}`);
        return Response.json({ data: [{ id: "42", name: "Handloom" }] });
    };
    assert.deepEqual(await searchTestInterests(config, account, " Handloom ", fetcher), [{ id: "42", name: "Handloom", type: "interests" }]);
    await assert.rejects(searchTestInterests(config, "999", "Handloom", fetcher), /approved/);
    await assert.rejects(searchTestInterests(config, account, "", fetcher), /2-80/);
    assert.equal(calls, 1);
    await assert.rejects(searchTestInterests(config, account, "Handloom", async () => Response.json({ data: [{ id: "bad", name: "Fake" }] })), /invalid interest/);
});
test("independent cells retain distinct ages, gender, themes and typed demographic/behaviour options", () => {
    const plan = structuredClone(initialLabPlan);
    const cells = plan.cells;
    cells[3] = { ...cells[3], age: { min: 18, max: 24 }, gender: "women",
        interests: [{ id: "42", name: "Actor affinity", type: "interests" }] };
    cells[5] = { ...cells[5], age: { min: 35, max: 65 }, gender: "men",
        interests: [{ id: "43", name: "Frequent travelers", type: "behaviors", path: ["Behaviors", "Travel"] }] };
    const result = buildAudienceTest(plan);
    assert.equal(result.cells[3]?.gender, "women");
    assert.equal(result.cells[3]?.age.min, 18);
    assert.equal(result.cells[5]?.age.max, 65);
    assert.equal(result.cells[5]?.interests[0]?.type, "behaviors");
    assert.equal(result.cells[0]?.interests.length, 0);
    assert.deepEqual(independentLabPlan(JSON.parse(JSON.stringify(plan))), plan);
});
test("legacy five-theme plans migrate explicitly without losing selected interests or age conditions", () => {
    const old = structuredClone(initialLabPlan);
    delete old.cells;
    delete old.activeBatchKeys;
    delete old.testVariable;
    old.interests.craft = [{ id: "42", name: "Handloom" }];
    const migrated = independentLabPlan(old);
    assert.equal(migrated.cells?.length, 10);
    assert.equal(migrated.cells?.filter(cell => cell.interests[0]?.id === "42").length, 2);
    assert.equal(migrated.cells?.filter(cell => cell.themeId === "broad").length, 2);
    assert.equal(migrated.cells?.[1]?.age.min, 35);
});
test("independent plan validation blocks invalid cells, malformed typed options and targeted broad controls", () => {
    for (const change of [
        (p) => { p.cells.pop(); },
        (p) => { p.cells[1].key = p.cells[0].key; },
        (p) => { p.cells[0].themeId = "actors"; },
        (p) => { p.cells[1].age.min = 17; },
        (p) => { p.cells[1].age = { min: 55, max: 25 }; },
        (p) => { p.cells[0].interests = [{ id: "42", name: "Not broad" }]; }
    ]) {
        const plan = structuredClone(initialLabPlan);
        change(plan);
        assert.throws(() => readLabPlan(plan));
    }
    const plan = structuredClone(initialLabPlan);
    plan.cells[1].interests = [{ id: "42", name: "Bad type", type: "income" }];
    assert.throws(() => readLabPlan(plan));
});
test("detailed targeting preserves selected category and returned taxonomy without inventing options", async () => {
    for (const type of ["behaviors", "work_positions", "industries", "education_statuses", "life_events"]) {
        const results = await searchTestInterests(config, account, "Travel", async (input, init) => {
            const url = new URL(String(input));
            assert.equal(url.searchParams.get("limit_type"), type);
            assert.equal(url.searchParams.get("type"), null);
            assert.notEqual(init?.method, "POST");
            return Response.json({ data: [{ id: "123", name: "Returned option", path: ["Category", "Child"], description: "Meta description" }] });
        }, type);
        assert.equal(results[0]?.type, type);
        assert.deepEqual(results[0]?.path, ["Category", "Child"]);
    }
});
function fixture(options = {}) {
    const calls = [];
    const fetcher = async (input, init) => {
        assert.notEqual(init?.method, "POST");
        const url = new URL(String(input)), path = url.pathname.replace("/v27.0/", "");
        calls.push(path);
        if (path === `act_${account}`)
            return Response.json({ id: path, currency: "INR", timezone_name: "Asia/Kolkata" });
        if (options.failSecond && path === "124")
            return Response.json({ error: {
                    code: 80004, error_subcode: 2446079, message: "private-message-must-not-leak"
                } }, { status: 400 });
        if (["123", "124"].includes(path))
            return Response.json({ id: path, account_id: options.wrongOwner ? "999" : account,
                name: `Test ${path}`, campaign_id: "456", daily_budget: "50000", targeting: { age_min: 25, age_max: 34 },
                attribution_spec: [{ event_type: "CLICK_THROUGH", window_days: 7 }], optimization_goal: "OFFSITE_CONVERSIONS" });
        if (path.endsWith("/insights")) {
            assert.equal(url.searchParams.get("action_attribution_windows"), '["7d_click"]');
            assert.equal(url.searchParams.get("action_report_time"), "impression");
            assert.deepEqual(JSON.parse(url.searchParams.get("time_range")), period);
            return Response.json({ data: options.noRows ? [] : [{ adset_id: options.wrongInsight ? "999" : path.split("/")[0],
                        spend: "500", actions: [{ action_type: "offsite_conversion.fb_pixel_purchase", value: "2" },
                            { action_type: "purchase", value: "99" }],
                        action_values: [{ action_type: "offsite_conversion.fb_pixel_purchase", value: "1500" }] }],
                ...(options.paging ? { paging: { next: "https://graph.facebook.com/next" } } : {}) });
        }
        throw new Error("Unexpected request");
    };
    return { calls, fetcher };
}
test("mapped results verify ownership and use same-period website-only purchase metrics without writes", async () => {
    const f = fixture();
    const results = await fetchTestResults(config, account, mapping, period, f.fetcher);
    assert.equal(results.length, 2);
    assert.equal(results[0]?.purchases, 2);
    assert.equal(results[0]?.value, 1500);
    assert.equal(results[0]?.dailyBudget, 500);
    assert.equal(results[0]?.key, mapping[0]?.key);
    assert.deepEqual(f.calls, [`act_${account}`, "123", "123/insights", "124", "124/insights"]);
});
test("refuses duplicate mappings, invalid/completed-date ranges and empty mappings before network reads", async () => {
    const f = fixture();
    await assert.rejects(fetchTestResults(config, account, [], period, f.fetcher), /Map 1-10/);
    await assert.rejects(fetchTestResults(config, account, [mapping[0], mapping[0]], period, f.fetcher), /distinct/);
    await assert.rejects(fetchTestResults(config, account, mapping, { since: "2026-02-30", until: period.until }, f.fetcher), /completed/);
    await assert.rejects(fetchTestResults(config, account, mapping, { since: "2099-01-01", until: "2099-01-02" }, f.fetcher), /completed/);
    await assert.rejects(fetchTestResults(config, account, mapping, { since: period.until, until: period.since }, f.fetcher), /completed/);
    assert.equal(f.calls.length, 0);
});
test("failed, partial or mismatched insight responses never return a partial leaderboard or retry", async () => {
    for (const options of [{ wrongOwner: true }, { paging: true }, { wrongInsight: true }]) {
        await assert.rejects(fetchTestResults(config, account, mapping, period, fixture(options).fetcher));
    }
    const f = fixture({ failSecond: true });
    await assert.rejects(fetchTestResults(config, account, mapping, period, f.fetcher), error => error instanceof Error && /80004/.test(error.message) && /rate limiting/.test(error.message) && !error.message.includes("private-message"));
    assert.deepEqual(f.calls, [`act_${account}`, "123", "123/insights", "124"]);
    const empty = await fetchTestResults(config, account, mapping, period, fixture({ noRows: true }).fetcher);
    assert.ok(empty.every(row => row.purchases === null && row.value === null && row.spend === null));
});
