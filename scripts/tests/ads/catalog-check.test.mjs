import { test } from "node:test";
import assert from "node:assert/strict";
import { compareCatalogProducts, inspectCatalogs, inspectProductSets } from "../../../src/ads/lib/catalog-check.ts";
const products = [
    { id: "1", title: "Available", handle: "one", available: true },
    { id: "2", title: "Missing", handle: "two", available: true },
    { id: "3", title: "Unavailable", handle: "three", available: false }
];
test("compares product handles without claiming variant eligibility", () => {
    const result = compareCatalogProducts("99", "Catalog", products, [
        { id: "11", url: "https://poshakhfabrics.com/products/one?variant=1", availability: "in stock", errors: [] },
        { id: "12", url: "https://evil.example/products/two", availability: "in stock" },
        { id: "13", url: "https://row.poshakhfabrics.com/products/one", availability: "out of stock" }
    ]);
    assert.equal(result.matchingProducts, 1);
    assert.equal(result.inStockProducts, 1);
    assert.deepEqual(result.unmatchedProducts, ["Missing"]);
    assert.equal(result.unknownErrorItems, 2);
});
test("traverses only fixed endpoints and uses cursor rather than Meta next URL", async () => {
    const seen = [];
    const fetcher = async (input) => {
        const url = new URL(String(input));
        seen.push(`${url.origin}${url.pathname}`);
        if (url.hostname === "poshakhfabrics.com")
            return Response.json({ products: [
                    { id: 1, title: "Available", handle: "one", variants: [{ available: true }] }
                ] });
        if (url.pathname.endsWith("/owned_product_catalogs"))
            return Response.json({ data: [{ id: "99", name: "Catalog" }] });
        if (!url.searchParams.has("after"))
            return Response.json({ data: [{ id: "11", url: "https://poshakhfabrics.com/products/one", availability: "in stock" }],
                paging: { next: "https://evil.example/", cursors: { after: "next" } } });
        return Response.json({ data: [] });
    };
    const result = await inspectCatalogs({ token: "fixture", version: "v27.0" }, fetcher);
    assert.equal(result.catalogs[0]?.matchingProducts, 1);
    assert.ok(seen.every(url => url.startsWith("https://poshakhfabrics.com/") || url.startsWith("https://graph.facebook.com/")));
});
test("surfaces access errors and does not report partial comparisons", async () => {
    await assert.rejects(inspectCatalogs({ token: "fixture", version: "v27.0" }, async (input) => String(input).includes("products.json") ? Response.json({ products: [] }) : new Response("", { status: 403 })), /HTTP 403/);
    assert.throws(() => compareCatalogProducts("99", "Catalog", products, [{ id: "11", errors: "bad" }]), /invalid list/);
    assert.throws(() => compareCatalogProducts("99", "Catalog", products, [{ id: "11" }, { id: "11" }]), /duplicate/);
});
test("product-set checks verify catalog ownership and compare set members", async () => {
    const seen = [];
    const fetcher = async (input) => {
        const url = new URL(String(input));
        seen.push(url.pathname);
        if (url.hostname === "poshakhfabrics.com")
            return Response.json({ products: [
                    { id: 1, title: "Available", handle: "one", variants: [{ available: true }] }
                ] });
        if (url.pathname.endsWith("/owned_product_catalogs"))
            return Response.json({ data: [{ id: "99", name: "Catalog" }] });
        if (url.pathname.endsWith("/99/product_sets"))
            return Response.json({ data: [{ id: "88", name: "Set", product_count: 1 }, { id: "77", name: "Empty", product_count: 0 }] });
        if (url.pathname.endsWith("/88/products"))
            return Response.json({ data: [
                    { id: "11", url: "https://poshakhfabrics.com/products/one", availability: "in stock", errors: [] }
                ] });
        throw new Error("Unexpected request");
    };
    const result = await inspectProductSets({ token: "fixture", version: "v27.0" }, "99", fetcher);
    assert.equal(result.availableCount, 1);
    assert.equal(result.sets[0]?.matchingProducts, 1);
    assert.equal(result.sets[0]?.inStockProducts, 1);
    assert.equal(result.excludedSets, 1);
    assert.ok(seen.includes("/v27.0/99/product_sets"));
    await assert.rejects(inspectProductSets({ token: "fixture", version: "v27.0" }, "98", fetcher), /not returned as owned/);
});
test("product-set lookup refuses errors and duplicate sets", async () => {
    const fetcher = async (input) => {
        const url = String(input);
        if (url.includes("products.json"))
            return Response.json({ products: [] });
        if (url.includes("owned_product_catalogs"))
            return Response.json({ data: [{ id: "99", name: "Catalog" }] });
        if (url.includes("product_sets"))
            return Response.json({ data: [{ id: "88", name: "One", product_count: 1 }, { id: "88", name: "Two", product_count: 1 }] });
        return new Response("", { status: 403 });
    };
    await assert.rejects(inspectProductSets({ token: "fixture", version: "v27.0" }, "99", fetcher), /duplicate product-set/);
});
