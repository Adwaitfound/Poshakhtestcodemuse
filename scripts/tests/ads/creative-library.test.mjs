import { test } from "node:test";
import assert from "node:assert/strict";
import { fetchCreativeLibraryPage } from "../../../src/ads/lib/creative-library.ts";
const config = { token: "fixture", version: "v27.0" };
const account = "3802939053359868";
test("loads one page, uses the cursor rather than provider next URL, and preserves account isolation", async () => {
    const first = await fetchCreativeLibraryPage(config, account, "", async (input, init) => {
        const url = new URL(String(input));
        assert.equal(url.origin, "https://graph.facebook.com");
        assert.equal(url.pathname, `/v27.0/act_${account}/adcreatives`);
        assert.equal(url.searchParams.get("limit"), "50");
        assert.equal(url.searchParams.has("access_token"), false);
        assert.equal(new Headers(init?.headers).get("authorization"), "Bearer fixture");
        return Response.json({ data: [{ id: "123", name: "Example" }, { id: "124" }],
            paging: { next: "https://untrusted.invalid/?access_token=secret", cursors: { after: "next+cursor" } } });
    });
    assert.deepEqual(first, { assets: [{ id: "123", name: "Example" }, { id: "124", name: "(Unnamed creative)" }], nextCursor: "next+cursor" });
    const second = await fetchCreativeLibraryPage(config, account, first.nextCursor, async (input) => {
        const url = new URL(String(input));
        assert.equal(url.hostname, "graph.facebook.com");
        assert.equal(url.searchParams.get("after"), "next+cursor");
        return Response.json({ data: [] });
    });
    assert.deepEqual(second, { assets: [], nextCursor: null });
    await assert.rejects(fetchCreativeLibraryPage(config, "325761860503286", ""), /approved/);
});
test("fails explicitly for invalid cursors, repeated IDs and malformed or failed provider pages", async () => {
    await assert.rejects(fetchCreativeLibraryPage(config, account, "\n"), /cursor/);
    await assert.rejects(fetchCreativeLibraryPage(config, account, "same", async () => Response.json({
        data: [], paging: { next: "https://example.com", cursors: { after: "same" } }
    })), /repeated/);
    await assert.rejects(fetchCreativeLibraryPage(config, account, "", async () => Response.json({ data: [{ id: "1" }, { id: "1" }] })), /duplicate/);
    await assert.rejects(fetchCreativeLibraryPage(config, account, "", async () => Response.json({ data: [], paging: { next: "https://example.com" } })), /invalid object/);
    await assert.rejects(fetchCreativeLibraryPage(config, account, "", async () => new Response("", { status: 403 })), /HTTP 403/);
});
