import { test } from "node:test";
import assert from "node:assert/strict";
import { initialLabPlan, buildAudienceTest } from "../../../src/ads/lib/audience-lab.ts";
import { applyProductAudiences, inferProductCategory, recommendProductAudiences } from "../../../src/ads/lib/product-audiences.ts";
const tops = [
    { name: "Peacock Pichwai top", category: "tops", features: "cotton, printed keyhole top" },
    { name: "Ocean Blue Vanaspati top", category: "tops", features: "cotton" },
    { name: "Sage Green top", category: "tops", features: "" }
];
test("product-led briefs output ten actionable audience tests tied to all three supplied garments", () => {
    const briefs = recommendProductAudiences(tops);
    assert.equal(briefs.length, 10);
    assert.equal(new Set(briefs.map(brief => brief.cell.key)).size, 10);
    assert.equal(briefs.filter(brief => brief.priority === "Control").length, 1);
    assert.equal(briefs.filter(brief => brief.priority === "Product-fit hypothesis").length, 4);
    assert.ok(briefs.every(brief => brief.productReasons.length === 3 && brief.creative.length > 20 &&
        brief.cell.age.min === 25 && brief.cell.age.max === 54 && brief.cell.gender === "all" &&
        brief.cell.interests.length === 0));
    assert.ok(briefs.every(brief => brief.productReasons.every((reason, slot) => reason.includes(tops[slot].name))));
    assert.ok(briefs.some(brief => brief.searches.some(search => search.query === "Alia Bhatt")));
    assert.ok(briefs.some(brief => brief.searches.some(search => search.query === "Frequent travelers" && search.type === "behaviors")));
    assert.ok(!JSON.stringify(briefs).includes('"id":'));
});
test("garment selection materially changes actor, brand, styling and creative recommendations", () => {
    const sarees = tops.map((product, index) => ({ name: `Saree ${index + 1}`, category: "sarees", features: "silk" }));
    const a = recommendProductAudiences(tops), b = recommendProductAudiences(sarees);
    assert.notDeepEqual(a.map(brief => brief.searches), b.map(brief => brief.searches));
    assert.ok(b.some(brief => brief.searches.some(search => search.query === "Vidya Balan")));
    assert.ok(b.some(brief => brief.searches.some(search => search.query === "Biba")));
    assert.ok(b.some(brief => brief.cell.name === "Contemporary ethnic dressing"));
    assert.ok(!b.some(brief => brief.cell.name === "Cotton comfort & everyday dressing"));
    assert.ok(b.every(brief => brief.productReasons.every(reason => reason.includes("sarees support"))));
});
test("classification does not falsely identify unknown products and accepts explicit category confirmation", () => {
    assert.equal(inferProductCategory("Cotton keyhole top"), "tops");
    assert.equal(inferProductCategory("Silk saree"), "sarees");
    assert.equal(inferProductCategory("Kalamkari kurti"), "kurtis");
    assert.equal(inferProductCategory("Sage Green"), null);
    assert.equal(inferProductCategory("Laptop bag"), null);
    assert.throws(() => recommendProductAudiences([]), /Confirm three/);
    assert.throws(() => recommendProductAudiences([tops[0], tops[0], tops[2]]), /Confirm three/);
    assert.throws(() => recommendProductAudiences([{ ...tops[0], name: "" }, tops[1], tops[2]]));
});
test("apply preserves budget, account, creative notes and strips prior selected signals without live effects", () => {
    const before = structuredClone(initialLabPlan);
    before.cells[1].interests = [{ id: "42", name: "Old signal", type: "interests" }];
    const original = JSON.stringify(before);
    const after = applyProductAudiences(before, tops);
    assert.equal(JSON.stringify(before), original);
    assert.equal(after.daily, before.daily);
    assert.equal(after.account, before.account);
    assert.deepEqual(after.creatives, before.creatives);
    assert.deepEqual(after.products, tops.map(product => product.name));
    assert.ok(after.cells?.every(cell => cell.interests.length === 0 && cell.hypothesis.includes("not a historically proven audience")));
    assert.equal(buildAudienceTest(after).cells.length, 10);
});
