import { test } from "node:test";
import assert from "node:assert/strict";
import { metricGuide } from "../../../src/ads/lib/metric-guide.ts";
test("metric labels stay distinct and distinguish attributed purchases from customer acquisition", () => {
    assert.equal(new Set(Object.values(metricGuide).map(metric => metric.label)).size, 5);
    assert.equal(metricGuide.cpa.label, "Cost per purchase");
    assert.match(metricGuide.purchases.label, /Meta/);
    assert.match(metricGuide.purchases.definition, /not all store orders or verified new customers/);
    assert.match(metricGuide.cpa.definition, /not a verified cost per new customer/);
});
test("definitions explain ratios, unavailable denominators, tracking limitations and non-profit value", () => {
    assert.match(metricGuide.roas.definition, /purchase value divided by ad spend/);
    assert.match(metricGuide.roas.definition, /Unavailable when spend is zero/);
    assert.match(metricGuide.cpa.definition, /spend divided by Meta-attributed website purchases/);
    assert.match(metricGuide.cpa.definition, /Unavailable when no purchases/);
    assert.match(metricGuide.purchases.definition, /Zero may reflect missing tracking/);
    assert.match(metricGuide.value.definition, /Not Shopify sales, net revenue or profit/);
});
