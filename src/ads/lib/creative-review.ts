import { createHash } from "node:crypto";
import { validatePauseTarget } from "./campaign-pause";
import { fetchExistingPagePost } from "./existing-page-post";
import { accountResponseJson } from "./meta";
import { record,text } from "./reporting";
export type CreativeReview = {
    id: string;
    account: string;
    name: string;
    title: string;
    body: string;
    story: string;
    assetFeed: string | null;
    thumbnail: string | null;
    fingerprint: string;
};
function stable(value: unknown): string {
    if (value === null || typeof value !== "object")
        return JSON.stringify(value);
    if (Array.isArray(value))
        return `[${value.map(stable).join(",")}]`;
    const obj = record(value);
    return `{${Object.keys(obj).sort().map(key => `${JSON.stringify(key)}:${stable(obj[key])}`).join(",")}}`;
}
function safeThumbnail(value: unknown): string | null {
    if (typeof value !== "string" || !value)
        return null;
    try {
        const url = new URL(value);
        if (url.protocol !== "https:" || url.username || url.password ||
            [...url.searchParams.keys()].some(key => /token|secret|password/i.test(key)) ||
            !(url.hostname === "fbcdn.net" || url.hostname.endsWith(".fbcdn.net") ||
                url.hostname === "facebook.com" || url.hostname.endsWith(".facebook.com")))
            return null;
        return url.toString();
    }
    catch {
        return null;
    }
}
function display(value: unknown): unknown {
    if (typeof value === "string") {
        try {
            const url = new URL(value);
            if (url.username)
                url.username = "[redacted]";
            if (url.password)
                url.password = "[redacted]";
            for (const key of new Set(url.searchParams.keys()))
                if (/token|secret|password/i.test(key))
                    url.searchParams.set(key, "[redacted]");
            return url.toString();
        }
        catch {
            return value;
        }
    }
    if (Array.isArray(value))
        return value.map(display);
    if (value !== null && typeof value === "object") {
        return Object.fromEntries(Object.entries(record(value)).map(([key, item]) => [key, /token|secret|password/i.test(key) ? "[redacted]" : display(item)]));
    }
    return value;
}
export async function fetchCreativeReview(config: {
    token: string;
    version: string;
}, account: string, id: string, fetcher: typeof fetch = fetch): Promise<CreativeReview> {
    validatePauseTarget(account, id);
    const response = await fetcher(`https://graph.facebook.com/${config.version}/${id}?fields=id,account_id,name,title,body,thumbnail_url,object_story_spec,asset_feed_spec,effective_object_story_id`, {
        headers: { Authorization: `Bearer ${config.token}` }, cache: "no-store", redirect: "error", signal: AbortSignal.timeout(20000)
    });
    const row = record(await accountResponseJson(response, account, "creative review"));
    if (text(row.id) !== id || text(row.account_id) !== account)
        throw new Error("Meta did not confirm the creative belongs to this account.");
    let existingPost: Record<string, unknown> | null = null;
    if ((!row.object_story_spec || typeof row.object_story_spec !== "object" || Array.isArray(row.object_story_spec) || !Object.keys(row.object_story_spec).length) &&
        (!row.asset_feed_spec || typeof row.asset_feed_spec !== "object" || Array.isArray(row.asset_feed_spec) || !Object.keys(row.asset_feed_spec).length)) {
        const post = row.effective_object_story_id;
        if (typeof post !== "string" || !/^\d+_\d+$/.test(post))
            throw new Error("Meta did not provide creative content for review. Review it in Ads Manager before using it.");
        existingPost = await fetchExistingPagePost(config, post, fetcher);
    }
    const content = {
        id, account, name: typeof row.name === "string" ? row.name : "",
        title: typeof row.title === "string" ? row.title : "",
        body: typeof row.body === "string" ? row.body : "",
        story: existingPost ? { existing_page_post: existingPost } : row.object_story_spec ?? null, assetFeed: row.asset_feed_spec ?? null,
        effectiveStoryId: row.effective_object_story_id ?? null
    };
    const story = JSON.stringify(display(content.story), null, 2);
    const assetFeed = content.assetFeed === null ? null : JSON.stringify(display(content.assetFeed), null, 2);
    if (story.length + (assetFeed?.length ?? 0) > 100000)
        throw new Error("Creative details are too large to review here. Review them in Ads Manager.");
    return {
        id, account, name: String(display(content.name)), title: String(display(content.title)), body: String(display(content.body)),
        story, assetFeed,
        thumbnail: safeThumbnail(row.thumbnail_url),
        fingerprint: createHash("sha256").update(stable(content)).digest("hex")
    };
}
