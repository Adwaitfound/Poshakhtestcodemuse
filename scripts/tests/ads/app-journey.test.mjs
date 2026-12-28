import { test } from "node:test";
import assert from "node:assert/strict";
import { extraTools, journeySection, mainJourney } from "../../../src/ads/lib/app-journey.ts";
test("keeps four simple primary destinations with unique tool links", () => {
    assert.deepEqual(mainJourney.map(item => item.href), ["/ads", "/ads/campaign-review", "/ads/test-scale", "/ads/create"]);
    const paths = [...mainJourney, ...extraTools].map(item => item.href);
    assert.equal(new Set(paths).size, paths.length);
    assert.ok(extraTools.every(item => item.steps.length === 3 && item.steps.every(step => step.trim())));
    assert.ok(!paths.includes("/ads/login"));
});
test("secondary task pages highlight their parent without treating every path as Home", () => {
    assert.equal(journeySection("/ads"), "/ads");
    assert.equal(journeySection("/ads/audience-lab"), "/ads/test-scale");
    assert.equal(journeySection("/ads/campaign-budget"), "/ads/campaign-review");
    assert.equal(journeySection("/ads/campaign-pause"), "/ads/campaign-review");
    assert.equal(journeySection("/ads/create/review"), "/ads/create");
    assert.equal(journeySection("/ads/explorer"), "/ads/explorer");
    assert.equal(journeySection("/unknown"), "/unknown");
});
