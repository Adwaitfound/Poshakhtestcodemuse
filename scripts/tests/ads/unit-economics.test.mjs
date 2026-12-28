import { test } from "node:test";
import assert from "node:assert/strict";
import { calculateEconomics, readEconomics } from "../../../src/ads/lib/unit-economics.ts";
test("break-even uses items per order, deductions and acquisition cost", () => {
    const input = { revenue: "2000", items: "2", itemCost: "600", deductions: "200", acquisition: "300" };
    assert.deepEqual(calculateEconomics(input), { contribution: 600, breakEvenRoas: 2000 / 600, resultAfterAds: 300 });
    assert.deepEqual(readEconomics(input), input);
});
test("zero or negative contribution cannot yield break-even ROAS", () => {
    for (const revenue of ["1200", "1000"]) {
        const result = calculateEconomics({ revenue, items: "2", itemCost: "600", deductions: "0", acquisition: "" });
        assert.equal(result.breakEvenRoas, null);
        assert.equal(result.resultAfterAds, null);
    }
});
test("required values, decimals and saved state are validated", () => {
    const input = { revenue: "2000", items: "1", itemCost: "600", deductions: "0", acquisition: "" };
    for (const change of [{ revenue: "" }, { items: "0" }, { itemCost: "-1" }, { deductions: "" }, { acquisition: "NaN" }]) {
        assert.throws(() => calculateEconomics({ ...input, ...change }));
    }
    assert.throws(() => readEconomics({ ...input, items: 1 }));
});
