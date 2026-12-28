import { test } from "node:test";
import assert from "node:assert/strict";
import { compareIndiaRegions } from "../../../src/ads/lib/region-comparison.ts";
import { fetchShopifyRegions } from "../../../src/ads/lib/shopify.ts";
const config = { domain: "test.myshopify.com", version: "2026-10", token: "fixture" };
const period = { since: "2026-10-14", until: "2026-11-12" };
const json = (payload) => new Response(JSON.stringify(payload));
const order = (shippingAddress, status = "PAID", cancelledAt = null) => ({
    shippingAddress, cancelledAt, displayFinancialStatus: status, totalPriceSet: { shopMoney: { amount: "100", currencyCode: "INR" } }
});
const payload = (nodes, hasNextPage = false, endCursor = null) => ({
    data: { shop: { myshopifyDomain: config.domain, currencyCode: "INR", ianaTimezone: "Asia/Kolkata" }, orders: { nodes, pageInfo: { hasNextPage, endCursor } } }
});
const meta = (region, country = "IN") => ({ dimensions: [country, region], impressions: 10, spend: 10, purchases: null, value: null });
test("Shopify aggregates eligible orders by shipping state and reports missing locations without exposing customer fields", async () => {
    let page = 0;
    const fetcher = async (input, init) => {
        page++;
        assert.equal(String(input), `https://${config.domain}/admin/api/${config.version}/graphql.json`);
        assert.equal(init?.method, "POST");
        assert.equal(init?.redirect, "error");
        assert.equal(init?.cache, "no-store");
        assert.equal(new Headers(init?.headers).get("X-Shopify-Access-Token"), config.token);
        const body = JSON.parse(String(init?.body));
        assert.match(body.query, /shippingAddress\s*\{\s*countryCodeV2 province\s*\}/);
        assert.doesNotMatch(body.query, /customer|address1|address2|email|phone|mutation/i);
        assert.ok(body.variables.filter.includes("2026-10-14T00:00:00Z"));
        assert.equal(body.variables.after, page === 1 ? null : "cursor");
        return page === 1 ? json(payload([
            order({ countryCodeV2: "IN", province: "Maharashtra" }),
            order(null),
            order({ countryCodeV2: "IN", province: "Maharashtra" }, "PENDING")
        ], true, "cursor")) : json(payload([
            order({ countryCodeV2: "IN", province: "maharashtra" }, "REFUNDED"),
            order({ countryCodeV2: "IN", province: "Karnataka" }, "PARTIALLY_REFUNDED"),
            order({ countryCodeV2: "IN", province: "Goa" }, "PAID", "2026-10-20")
        ]));
    };
    const result = await fetchShopifyRegions(config, period, fetcher);
    assert.equal(result.store.orders, 4);
    assert.equal(result.store.grossOrderValue, 400);
    assert.equal(result.missingLocationOrders, 1);
    assert.equal(result.missingLocationValue, 100);
    assert.deepEqual(result.regions, [
        { country: "IN", region: "Maharashtra", orders: 2, grossOrderValue: 200 },
        { country: "IN", region: "Karnataka", orders: 1, grossOrderValue: 100 }
    ]);
});
test("omitted address fields, provider errors and truncated pagination are failures", async () => {
    const { shippingAddress: _, ...missingAddress } = order(null);
    await assert.rejects(fetchShopifyRegions(config, period, async () => json(payload([missingAddress]))), /did not return/);
    await assert.rejects(fetchShopifyRegions(config, period, async () => json(payload([order({ countryCodeV2: "IN" })]))), /did not return/);
    await assert.rejects(fetchShopifyRegions(config, period, async () => json({ errors: [{ message: "private details" }] })), /rejected/);
    await assert.rejects(fetchShopifyRegions(config, period, async () => json(payload([], true, "cursor"))), /repeated/);
    let count = 0;
    await assert.rejects(fetchShopifyRegions(config, period, async () => json(payload([], true, `cursor-${++count}`))), /2,000/);
});
test("region comparison uses country and exact normalized name, preserving unmatched and ambiguous data", () => {
    const rows = compareIndiaRegions([meta("Maharashtra"), meta("Delhi"), meta("Other", "US")], [
        { country: "IN", region: "  MAHARASHTRA  ", orders: 4, grossOrderValue: 100 },
        { country: "IN", region: "Karnataka", orders: 2, grossOrderValue: 50 },
        { country: "US", region: "Delhi", orders: 3, grossOrderValue: 50 }
    ]);
    assert.equal(rows.length, 3);
    assert.equal(rows[0]?.match, "matched");
    assert.equal(rows[0]?.shopify?.orders, 4);
    assert.equal(rows.find(row => row.label === "Delhi")?.match, "meta-only");
    assert.equal(rows.find(row => row.label === "Karnataka")?.match, "shopify-only");
    const ambiguous = compareIndiaRegions([meta("Delhi"), meta(" DELHI ")], [{ country: "IN", region: "Delhi", orders: 1, grossOrderValue: 50 }]);
    assert.equal(ambiguous.length, 3);
    assert.ok(ambiguous.every(row => row.match === "ambiguous" && !(row.meta && row.shopify)));
});
