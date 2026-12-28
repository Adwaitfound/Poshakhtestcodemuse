import { test } from "node:test";
import assert from "node:assert/strict";
import { fetchCreationAssets } from "../../../src/ads/lib/creation-assets.ts";
const config = { token: "fixture", version: "v27.0", ids: ["1", "2", "3"] };
test("asset lookup separates empty, unavailable and successful responses", async () => {
    const fetcher = async (input) => {
        const url = new URL(String(input));
        if (url.pathname.endsWith("/adspixels"))
            return Response.json({ data: [{ id: "11", name: "Pixel" }] });
        if (url.pathname.endsWith("/promote_pages"))
            return Response.json({ data: [] });
        return new Response("", { status: 400 });
    };
    const result = await fetchCreationAssets(config, "1", fetcher);
    assert.deepEqual(result.pixels, { status: "connected", assets: [{ id: "11", name: "Pixel" }] });
    assert.deepEqual(result.pages, { status: "connected", assets: [] });
});
test("invalid account and duplicate asset IDs are errors rather than empty lists", async () => {
    let calls = 0;
    const result = await fetchCreationAssets(config, "9", async () => { calls++; return Response.json({ data: [] }); });
    assert.equal(calls, 0);
    assert.equal(result.pixels.status, "error");
    assert.equal(result.pages.status, "error");
    const duplicates = await fetchCreationAssets(config, "1", async () => Response.json({ data: [
            { id: "22", name: "First" }, { id: "22", name: "Second" }
        ] }));
    assert.equal(duplicates.pixels.status, "error");
});
test("asset reads use GET, retain account scope and do not follow provider next URLs", async () => {
    const urls = [];
    const result = await fetchCreationAssets(config, "2", async (input, init) => {
        const url = new URL(String(input));
        urls.push(url);
        assert.equal(init?.method ?? "GET", "GET");
        assert.equal(init?.cache, "no-store");
        assert.equal(init?.redirect, "error");
        assert.match(url.pathname, /^\/v27\.0\/act_2\/(adspixels|promote_pages)$/);
        return Response.json(url.searchParams.has("after") ? { data: [{ id: "12", name: "Second" }] } :
            { data: [{ id: "11", name: "First" }], paging: { next: "https://untrusted.example/ignored", cursors: { after: "next-page" } } });
    });
    assert.equal(urls.length, 4);
    assert.equal(result.pixels.status, "connected");
    if (result.pixels.status === "connected")
        assert.equal(result.pixels.assets.length, 2);
});
test("a failed Page lookup does not hide pixels; missing names are labelled, malformed names rejected", async () => {
    const result = await fetchCreationAssets(config, "1", async (input) => String(input).includes("adspixels") ? Response.json({ data: [{ id: "11" }] }) : Response.json({ error: {} }, { status: 403 }));
    assert.deepEqual(result.pixels, { status: "connected", assets: [{ id: "11", name: "(Unnamed pixel)" }] });
    assert.equal(result.pages.status, "error");
    for (const row of [{ id: "11", name: {} }, { id: "1".repeat(31), name: "Too long" }]) {
        const malformed = await fetchCreationAssets(config, "1", async () => Response.json({ data: [row] }));
        assert.equal(malformed.pixels.status, "error");
    }
});
