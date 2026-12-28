import { test } from "node:test";
import assert from "node:assert/strict";
import { buildAdConcept } from "../../../src/ads/lib/ad-concept.ts";
const source = {
    kind: "cart-review", campaignId: "10", campaignName: "Campaign", adId: "20", adName: "Ad",
    creativeId: "30", spend: 500, purchases: 1, purchaseValue: 200, carts: 26, roas: 0.4
};
test("cart concept retains evidence and blocks unverified audience, product and launch", () => {
    const idea = buildAdConcept(source);
    assert.match(idea.title, /cart-reminder/);
    assert.match(idea.evidence, /26 add-to-cart events and 1 purchases/);
    assert.match(idea.evidence, /not necessarily from the same/);
    assert.match(idea.destination, /does not establish which products/);
    assert.ok(idea.blockers.some(item => item.includes("audience eligibility")));
    assert.ok(idea.blockers.some(item => item.includes("creation and activation")));
    assert.match(idea.creative, /not verified/);
});
test("scale concept does not attribute performance to creative or promise a budget change", () => {
    const idea = buildAdConcept({ ...source, kind: "scale-review", creativeId: null, purchases: 20, roas: 3 });
    assert.match(idea.evidence, /cannot be separated/);
    assert.match(idea.aim, /not an automatic budget increase/);
    assert.match(idea.creative, /did not return/);
});
