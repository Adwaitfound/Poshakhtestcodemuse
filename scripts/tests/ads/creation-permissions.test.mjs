import { test } from "node:test";
import assert from "node:assert/strict";
import { fetchCreationPermissions } from "../../../src/ads/lib/creation-permissions.ts";
const config = { token: "fixture", version: "v27.0" };
test("checks granted permissions without putting the token in the URL", async () => {
    const result = await fetchCreationPermissions(config, async (input, init) => {
        assert.equal(String(input), "https://graph.facebook.com/v27.0/me/permissions");
        assert.equal(new Headers(init?.headers).get("authorization"), "Bearer fixture");
        return Response.json({ data: [
                { permission: "ads_management", status: "granted" },
                { permission: "pages_read_engagement", status: "declined" }
            ] });
    });
    assert.deepEqual(result, { adsManagement: true, pagesReadEngagement: false });
    assert.deepEqual(await fetchCreationPermissions(config, async () => Response.json({
        data: [{ permission: "ads_management", status: "granted" }, { permission: "pages_read_engagement", status: "granted" }]
    })), { adsManagement: true, pagesReadEngagement: true });
});
test("reports provider and malformed response errors rather than treating them as denied permissions", async () => {
    await assert.rejects(fetchCreationPermissions(config, async () => new Response("", { status: 403 })), /HTTP 403/);
    await assert.rejects(fetchCreationPermissions(config, async () => Response.json({ data: null })), /valid permissions/);
    await assert.rejects(fetchCreationPermissions(config, async () => Response.json({ data: [{ permission: "ads_management" }] })), /invalid permissions/);
    await assert.rejects(fetchCreationPermissions(config, async () => Response.json({ data: [], paging: { next: "https://example.com" } })), /incomplete/);
});
