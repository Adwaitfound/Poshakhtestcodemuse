import { test } from "node:test";
import assert from "node:assert/strict";
import { estimateProductMargin, readProductMarginAssumptions } from "../../../src/ads/lib/product-margin.ts";
test("product margin targets use supplied item costs and clearly reject non-positive contribution", () => {
    assert.deepEqual(estimateProductMargin({ price: "1000", costs: "600" }), { contribution: 400, breakEvenRoas: 2.5 });
    assert.equal(estimateProductMargin({ price: "600", costs: "600" })?.breakEvenRoas, null);
    assert.throws(() => estimateProductMargin({ price: "", costs: "10" }), /Price/);
    assert.throws(() => estimateProductMargin({ price: "10", costs: "-1" }), /variable costs/);
    assert.equal(estimateProductMargin({ price: "", costs: "" }), null);
});
test("saved margin assumptions are bounded and restricted to numeric product IDs", () => {
    assert.deepEqual(readProductMarginAssumptions({ "123": { price: "100", costs: "40", approval: true } }), { "123": { price: "100", costs: "40" } });
    assert.throws(() => readProductMarginAssumptions({ bad: { price: "100", costs: "40" } }));
    assert.throws(() => readProductMarginAssumptions({ "123": { price: "x".repeat(33), costs: "0" } }));
});
