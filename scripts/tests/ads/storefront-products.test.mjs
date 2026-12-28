import { test } from "node:test";
import assert from "node:assert/strict";
import { fetchStorefrontProducts, storefrontProductUrl } from "../../../src/ads/lib/storefront-products.ts";
const product = { id: 123, title: "Test", handle: "test-product", variants: [{ available: false }, { available: true }] };
test("reads only the fixed storefront, reporting availability without assuming catalog eligibility", async () => {
    const result = await fetchStorefrontProducts(2, async (input, init) => {
        const url = new URL(String(input));
        assert.equal(url.origin, "https://poshakhfabrics.com");
        assert.equal(url.pathname, "/products.json");
        assert.equal(url.searchParams.get("page"), "2");
        assert.equal(url.searchParams.get("limit"), "50");
        assert.equal(init?.redirect, "error");
        return Response.json({ products: [product] });
    });
    assert.deepEqual(result, { products: [{ id: "123", title: "Test", handle: "test-product", available: true }], hasMore: false });
    assert.equal(storefrontProductUrl("test-product"), "https://poshakhfabrics.com/products/test-product");
});
test("rejects malformed, duplicate and incomplete data without returning partial products", async () => {
    for (const value of [
        { ...product, handle: "../bad" }, { ...product, variants: [] },
        { ...product, variants: [{ available: "true" }] }, { ...product, id: "bad" }
    ])
        await assert.rejects(fetchStorefrontProducts(1, async () => Response.json({ products: [value] })));
    await assert.rejects(fetchStorefrontProducts(1, async () => Response.json({ products: [product, product] })), /duplicate/);
    await assert.rejects(fetchStorefrontProducts(101), /valid storefront page/);
    await assert.rejects(fetchStorefrontProducts(1, async () => new Response("", { status: 403 })), /HTTP 403/);
});
test("marks a full page as potentially having more products", async () => {
    const products = Array.from({ length: 50 }, (_, i) => ({ ...product, id: i + 1, handle: `product-${i}` }));
    assert.equal((await fetchStorefrontProducts(1, async () => Response.json({ products }))).hasMore, true);
});
