import { test } from "node:test";
import assert from "node:assert/strict";
import { sourceCampaignDraft } from "../../../src/ads/lib/source-campaign-draft.ts";
const config = { token: "fixture", version: "v27.0" }, account = "3802939053359868";
const now = new Date("2026-11-14T20:00:00Z");
function provider(overrides = {}) {
    return async (input, init) => {
        assert.equal(init?.method, undefined);
        const url = new URL(String(input));
        if (url.pathname.endsWith("/99"))
            return Response.json({ id: "99", account_id: overrides.owner ?? account, name: "Video",
                creative: { id: "456" }, adset: { promoted_object: { pixel_id: overrides.pixel ?? "123", custom_event_type: "PURCHASE" },
                    campaign: { objective: overrides.objective ?? "OUTCOME_SALES" } } });
        if (url.pathname.endsWith("/456"))
            return url.searchParams.get("fields") === "id,account_id"
                ? Response.json({ id: "456", account_id: account })
                : Response.json({ id: "456", account_id: account, name: "Video",
                    object_story_spec: overrides.story ?? { page_id: "77", video_data: { video_id: "88", call_to_action: { value: { link: overrides.link ?? "https://poshakhfabrics.com/products/test" } } } },
                    ...(overrides.variants ? { asset_feed_spec: { link_urls: [{ website_url: "https://evil.example/" }] } } :
                        overrides.textVariants ? { asset_feed_spec: { optimization_type: "DEGREES_OF_FREEDOM", bodies: [{ text: "Variant" }],
                                titles: [{ text: "Title" }], promotional_metadata: { allowed_coupon_code_sources: ["ADVERTISER"], is_auto_update_allowed: true, product_catalog_id: "123" } } } : {}),
                    ...(overrides.assetFeed !== undefined ? { asset_feed_spec: overrides.assetFeed } : {}) });
        if (url.pathname.endsWith("/adspixels"))
            return Response.json({ data: [{ id: "123", name: "Pixel" }] });
        if (url.pathname.endsWith(`/act_${account}`))
            return Response.json({ id: `act_${account}`, currency: "INR", timezone_name: "Asia/Kolkata", account_status: 1 });
        throw new Error("Unexpected request");
    };
}
test("builds a validated single-creative draft with explicit proposed budget and India schedule using only reads", async () => {
    const plan = await sourceCampaignDraft(config, account, "99", provider(), now);
    assert.equal(plan.account, account);
    assert.equal(plan.creativeId, "456");
    assert.equal(plan.pixelId, "123");
    assert.equal(plan.start, "2026-11-16T10:00:00+05:30");
    assert.equal(plan.end, "2026-11-23T10:00:00+05:30");
    assert.equal(plan.budget, "5000");
    assert.equal(plan.gender, "all");
    assert.equal(plan.conversionDomain, "poshakhfabrics.com");
    assert.equal((await sourceCampaignDraft(config, account, "99", provider({ textVariants: true }), now)).creativeId, "456");
});
test("refuses unsupported destinations, variants, pixels, objectives and wrong ownership", async () => {
    await assert.rejects(sourceCampaignDraft(config, account, "99", provider({ link: "https://evil.example/" }), now), /destination/);
    await assert.rejects(sourceCampaignDraft(config, account, "99", provider({ variants: true }), now), /variants/);
    await assert.rejects(sourceCampaignDraft(config, account, "99", provider({ pixel: "999" }), now), /pixel/);
    await assert.rejects(sourceCampaignDraft(config, account, "99", provider({ objective: "OUTCOME_TRAFFIC" }), now), /sales campaign/);
    await assert.rejects(sourceCampaignDraft(config, account, "99", provider({ owner: "1" }), now), /belongs/);
    await assert.rejects(sourceCampaignDraft(config, "1", "99", provider(), now), /restricted/);
});
test("refuses unsafe destinations, unknown variant shapes and multi-destination stories", async () => {
    for (const link of ["http://poshakhfabrics.com/", "https://poshakhfabrics.com.evil.example/", "https://user:pass@poshakhfabrics.com/",
        "https://poshakhfabrics.com:8443/", "https://poshakhfabrics.com/?access_token=secret"]) {
        await assert.rejects(sourceCampaignDraft(config, account, "99", provider({ link }), now), /destination/);
    }
    for (const assetFeed of [{ bodies: [{ text: "Text", url: "https://evil.example/" }] },
        { promotional_metadata: { destination: "https://evil.example/" } }, { titles: "Text" },
        { promotional_metadata: { is_auto_update_allowed: "yes" } }]) {
        await assert.rejects(sourceCampaignDraft(config, account, "99", provider({ assetFeed }), now), /variants/);
    }
    await assert.rejects(sourceCampaignDraft(config, account, "99", provider({ story: {
            link_data: { link: "https://poshakhfabrics.com/", child_attachments: [{ link: "https://evil.example/" }] }
        } }), now), /destination/);
});
test("tomorrow's India schedule rolls across the year and preflight failures remain explicit", async () => {
    const plan = await sourceCampaignDraft(config, account, "99", provider(), new Date("2026-12-31T18:31:00Z"));
    assert.equal(plan.start, "2027-01-02T10:00:00+05:30");
    assert.equal(plan.end, "2027-01-09T10:00:00+05:30");
    const fetcher = (input, init) => String(input).includes("/adspixels")
        ? Promise.resolve(Response.json({ data: [] })) : provider()(input, init);
    await assert.rejects(sourceCampaignDraft(config, account, "99", fetcher, now), /pixel/i);
});
