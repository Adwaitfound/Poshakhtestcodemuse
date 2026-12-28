import { test } from "node:test";
import assert from "node:assert/strict";
import { suggestAccount } from "../../../src/ads/lib/account-suggestion.ts";
const period = { since: "2026-10-01", until: "2026-10-30" };
const base = { id: "1", name: "One", currency: "INR", timezone: "Asia/Kolkata", status: 1,
    spend: 1000, purchases: 20, purchaseValue: 2000, roas: 2, cpa: 50 };
const second = { ...base, id: "2", name: "Two", purchaseValue: 3000, roas: 3 };
test("screens comparable accounts using reported ROAS and a minimum purchase threshold", () => {
    assert.equal(suggestAccount([base, second], period, ["1", "2"]).candidateId, "2");
    assert.equal(suggestAccount([{ ...base, purchases: 19 }, second], period, ["1", "2"]).candidateId, null);
    assert.equal(suggestAccount([base, { ...second, roas: 2 }], period, ["1", "2"]).candidateId, null);
    assert.equal(suggestAccount([base, { ...second, status: 2 }], period, ["1", "2"]).candidateId, null);
    assert.throws(() => suggestAccount([base], period, ["1", "2"]), /Both approved/);
    assert.throws(() => suggestAccount([base, base], period, ["1", "2"]), /Both approved/);
});
