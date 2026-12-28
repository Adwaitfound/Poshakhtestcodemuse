import { test } from "node:test";
import assert from "node:assert/strict";
import { fetchMetaCreativePreview } from "../../../src/ads/lib/meta-creative-preview.ts";
const config = { token: "fixture", version: "v27.0", ids: ["123", "456"] };
function provider(body, account = "123") {
    return async (input) => String(input).includes("/previews?")
        ? Response.json({ data: [{ body }] })
        : Response.json({ id: "99", account_id: account });
}
test("validates account ownership and extracts only a Meta preview iframe URL", async () => {
    const url = await fetchMetaCreativePreview(config, "123", "99", provider('<iframe src="https://business.facebook.com/ads/api/preview_iframe.php?d=abc&amp;t=def" width="300"></iframe>'));
    assert.equal(url, "https://business.facebook.com/ads/api/preview_iframe.php?d=abc&t=def");
    await assert.rejects(fetchMetaCreativePreview(config, "456", "99", provider("", "123")), /belongs/);
    await assert.rejects(fetchMetaCreativePreview(config, "999", "99", provider("")), /account/);
});
test("rejects untrusted HTML, hosts and credential-bearing preview URLs", async () => {
    for (const body of [
        '<script>alert(1)</script><iframe src="https://www.facebook.com/ads/api/preview_iframe.php"></iframe>',
        '<iframe src="https://evil.example/ads/api/preview_iframe.php"></iframe>',
        '<iframe src="https://www.facebook.com/evil"></iframe>',
        '<iframe src="https://www.facebook.com/ads/api/preview_iframe.php?access_token=secret"></iframe>',
        '<iframe src="https://user:pass@www.facebook.com/ads/api/preview_iframe.php"></iframe>'
    ])
        await assert.rejects(fetchMetaCreativePreview(config, "123", "99", provider(body)));
});
test("does not mistake errors or absent preview for a successful preview", async () => {
    await assert.rejects(fetchMetaCreativePreview(config, "123", "99", async (input) => String(input).includes("/previews?") ? Response.json({ data: [] }) : Response.json({ id: "99", account_id: "123" })), /one preview/);
    await assert.rejects(fetchMetaCreativePreview(config, "123", "99", async () => new Response("", { status: 403 })), /HTTP 403/);
});
