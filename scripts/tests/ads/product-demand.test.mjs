import { test } from "node:test";
import assert from "node:assert/strict";
import { collectProductDemand, fetchProductDemand } from "../../../src/ads/lib/product-demand.ts";
const products = [
    { id: "1", title: "Available", handle: "one", available: true, skus: ["SKU1", "shared"] },
    { id: "2", title: "Sold out", handle: "two", available: false, skus: ["SKU2", "shared"] }
];
const line = (sku, quantity) => ({ quantity, sku });
const order = (nodes, status = "PAID", hasNextPage = false) => ({
    cancelledAt: null, displayFinancialStatus: status, lineItems: { nodes, pageInfo: { hasNextPage } }
});
test("counts original units and unique orders, and identifies unmatched lines", () => {
    const totals = new Map();
    const missing = collectProductDemand([
        order([line("SKU1", 2), line("SKU1", 1), line("SKU2", 1), line(null, 1), line("shared", 1)]),
        order([line("SKU1", 3)], "REFUNDED"),
        order([line("SKU1", 99)], "PENDING"),
        { ...order([line("SKU1", 99)]), cancelledAt: "2026-10-01" }
    ], products, totals);
    assert.equal(missing, 3);
    assert.deepEqual(totals.get("1"), { id: "1", title: "Available", url: "https://poshakhfabrics.com/products/one", orders: 2, units: 6 });
});
test("rejects incomplete or malformed eligible order lines", () => {
    assert.throws(() => collectProductDemand([order([line("SKU1", 1)], "PAID", true)], products, new Map()), /incomplete/);
    assert.throws(() => collectProductDemand([order([line("SKU1", 0)])], products, new Map()), /invalid original/);
    assert.throws(() => collectProductDemand([order([{ quantity: 1, sku: 9 }])], products, new Map()), /invalid line-item SKU/);
});
test("reads paginated Shopify orders and storefront using restricted queries", async () => {
    const fetcher = async (input, init) => {
        const url = new URL(String(input));
        if (url.hostname === "poshakhfabrics.com")
            return Response.json({ products: [
                    { id: 1, title: "Available", handle: "one", variants: [{ available: true, sku: "SKU1" }] }
                ] });
        assert.equal(url.hostname, "example.myshopify.com");
        const body = JSON.parse(String(init?.body));
        assert.match(body.query, /lineItems/);
        return Response.json({ data: {
                shop: { myshopifyDomain: "example.myshopify.com", currencyCode: "INR" },
                orders: { nodes: [order([line("SKU1", 2)])], pageInfo: { hasNextPage: false, endCursor: null } }
            } });
    };
    const result = await fetchProductDemand({ domain: "example.myshopify.com", version: "2026-10", token: "fixture" }, { since: "2026-10-01", until: "2026-10-30" }, fetcher);
    assert.equal(result.products[0]?.units, 2);
    assert.equal(result.availableProducts, 1);
    assert.equal(result.currency, "INR");
});
