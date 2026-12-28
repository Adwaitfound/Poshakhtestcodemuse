import { test } from "node:test";
import assert from "node:assert/strict";
import { analyseAudience } from "../../../src/ads/lib/audience-analysis.ts";
function row(dimensions, spend, purchases, value) {
    return { dimensions, spend, purchases, value, impressions: 100 };
}
function connected(rows) {
    return { status: "connected", rows };
}
test("analysis uses weighted breakdown baseline and separates volume from relative ROAS", () => {
    const volume = row(["25-34", "female"], 1000, 20, 2000);
    const relative = row(["35-44", "female"], 100, 5, 400);
    const tiny = row(["18-24", "male"], 1, 1, 100);
    const noPurchase = row(["45-54", "male"], 300, 0, 0);
    const result = analyseAudience(connected([tiny, noPurchase, relative, volume]));
    assert.equal(result.status, "ready");
    if (result.status !== "ready")
        throw new Error("Missing analysis.");
    assert.equal(result.spend, 1401);
    assert.equal(result.purchases, 26);
    assert.equal(result.value, 2500);
    assert.equal(result.baselineRoas, 2500 / 1401);
    assert.equal(result.purchaseLeader, volume);
    assert.equal(result.relativeLeader, relative);
    assert.equal(result.noPurchaseLeader, noPurchase);
});
test("only India rows are used for Indian regional insights and baseline", () => {
    const india = row(["IN", "Maharashtra"], 100, 5, 300);
    const usa = row(["US", "California"], 500, 100, 3000);
    const result = analyseAudience(connected([usa, india]), "IN");
    assert.equal(result.status, "ready");
    if (result.status !== "ready")
        throw new Error("Missing analysis.");
    assert.equal(result.spend, 100);
    assert.equal(result.baselineRoas, 3);
    assert.equal(result.purchaseLeader, india);
    assert.equal(result.relativeLeader, null);
});
test("missing and zero-spend data never creates a misleading candidate or divides by zero", () => {
    assert.deepEqual(analyseAudience({ status: "error", message: "Failed" }), { status: "unavailable", reason: "error" });
    assert.deepEqual(analyseAudience(connected([])), { status: "unavailable", reason: "empty" });
    assert.deepEqual(analyseAudience(connected([row(["US", "CA"], 100, 4, 600)]), "IN"), { status: "unavailable", reason: "empty" });
    const result = analyseAudience(connected([row(["unknown"], 0, 5, 50)]));
    assert.equal(result.status, "ready");
    if (result.status !== "ready")
        throw new Error("Missing analysis.");
    assert.equal(result.baselineRoas, null);
    assert.equal(result.relativeLeader, null);
    assert.equal(result.noPurchaseLeader, null);
});
test("candidate threshold is five purchases and the comparison is strictly above baseline", () => {
    const four = row(["high", "roas"], 1, 4, 100);
    const five = row(["qualified", "group"], 10, 5, 20);
    const other = row(["other", "group"], 100, 10, 0);
    const result = analyseAudience(connected([four, five, other]));
    assert.equal(result.status, "ready");
    if (result.status !== "ready")
        throw new Error("Missing analysis.");
    assert.equal(result.relativeLeader, five);
    const equal = analyseAudience(connected([row(["only"], 100, 5, 300)]));
    assert.equal(equal.status, "ready");
    if (equal.status !== "ready")
        throw new Error("Missing analysis.");
    assert.equal(equal.relativeLeader, null);
});
test("unavailable purchase metrics do not become zero-purchase or ROAS findings", () => {
    const missing = { ...row(["IN", "Maharashtra"], 500, 0, 0), purchases: null, value: null };
    const result = analyseAudience(connected([missing]), "IN");
    assert.equal(result.status, "ready");
    if (result.status !== "ready")
        throw new Error("Missing analysis.");
    assert.equal(result.purchases, null);
    assert.equal(result.value, null);
    assert.equal(result.baselineRoas, null);
    assert.equal(result.noPurchaseLeader, null);
    assert.equal(result.relativeLeader, null);
    assert.equal(result.spendLeader, missing);
});
