import { test } from "node:test";
import assert from "node:assert/strict";
import { calculatePlan, initialPlan, readCampaignPlan } from "../../../src/ads/lib/planner.ts";
test("default two-account plan calculates the agreed budget and targets", () => {
    assert.deepEqual(calculatePlan(initialPlan), {
        daily: 8000, total9868: 21000, total2764: 35000, total: 56000,
        costPerOrder: 800, revenueTarget: 24000, revenuePerOrder: 2400
    });
});
test("plan validates editable numbers and product links", () => {
    for (const plan of [
        { ...initialPlan, budget9868: "" }, { ...initialPlan, budget2764: "-5" },
        { ...initialPlan, days: "1.5" }, { ...initialPlan, orders: "0" },
        { ...initialPlan, roas: "101" }, { ...initialPlan, productLinks: "http://example.com" },
        { ...initialPlan, productLinks: "not a url" }, { ...initialPlan, creativeNotes: "x".repeat(5001) }
    ])
        assert.throws(() => calculatePlan(plan));
    assert.equal(calculatePlan({ ...initialPlan, productLinks: "https://poshakhfabrics.com/products/example" }).total, 56000);
});
test("stored plans reject incomplete or malformed values", () => {
    assert.deepEqual(readCampaignPlan(initialPlan), initialPlan);
    assert.throws(() => readCampaignPlan(null));
    assert.throws(() => readCampaignPlan({ ...initialPlan, days: 7 }));
    assert.throws(() => readCampaignPlan({}));
});
