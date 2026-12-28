import { test } from "node:test";
import assert from "node:assert/strict";
import { fetchCreativeReview } from "../../../src/ads/lib/creative-review.ts";
const config = { token: "fixture", version: "v27.0" };
const account = "3802939053359868";
const creative = { id: "123", account_id: account, name: "Example", body: "Copy",
    thumbnail_url: "https://images.fbcdn.net/example.jpg",
    object_story_spec: { page_id: "99", link_data: { link: "https://example.com/product", message: "Hello" } } };
test("review verifies account, exposes content and binds changes to fingerprint", async () => {
    const first = await fetchCreativeReview(config, account, "123", async () => Response.json(creative));
    assert.equal(first.body, "Copy");
    assert.match(first.story, /example.com\/product/);
    assert.equal(first.thumbnail, creative.thumbnail_url);
    const changed = await fetchCreativeReview(config, account, "123", async () => Response.json({ ...creative, body: "Changed" }));
    assert.notEqual(changed.fingerprint, first.fingerprint);
    const otherThumbnail = await fetchCreativeReview(config, account, "123", async () => Response.json({ ...creative, thumbnail_url: "https://evil.example/x" }));
    assert.equal(otherThumbnail.thumbnail, null);
    assert.equal(otherThumbnail.fingerprint, first.fingerprint);
    await assert.rejects(fetchCreativeReview(config, account, "123", async () => Response.json({ ...creative, account_id: "99" })), /belongs/);
    await assert.rejects(fetchCreativeReview(config, account, "123", async () => Response.json({ id: "123", account_id: account })), /content/);
    for (const content of [null, {}, [], "invalid"]) {
        await assert.rejects(fetchCreativeReview(config, account, "123", async () => Response.json({
            id: "123", account_id: account, object_story_spec: content, asset_feed_spec: content
        })), /content/);
    }
});
test("variants are displayed while credentials in metadata are redacted", async () => {
    const result = await fetchCreativeReview(config, account, "123", async () => Response.json({
        ...creative, asset_feed_spec: { titles: [{ text: "Title" }], access_token: "do-not-show",
            links: [{ url: "https://example.com/?access_token=do-not-show" }] }
    }));
    assert.ok(result.assetFeed?.includes("Title"));
    assert.ok(!result.assetFeed?.includes("do-not-show"));
});
test("redacts credentials in URLs and refuses sensitive thumbnail URLs", async () => {
    const result = await fetchCreativeReview(config, account, "123", async () => Response.json({
        ...creative,
        title: "https://user:password@example.com/?secret=first&secret=second",
        thumbnail_url: "https://images.fbcdn.net/example.jpg?password=sensitive",
        object_story_spec: { link: "https://user:password@example.com/?secret=first&secret=second" }
    }));
    for (const value of ["user", "password@", "first", "second", "sensitive"]) {
        assert.ok(!result.story.includes(value));
        assert.ok(!result.title.includes(value));
    }
    assert.equal(result.thumbnail, null);
});
