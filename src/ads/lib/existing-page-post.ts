import type { CreationConfig } from "./campaign-create";
import { providerJson,record } from "./reporting";
export async function fetchExistingPagePost(config: CreationConfig, post: string, fetcher: typeof fetch = fetch) {
    if (!/^\d+_\d+$/.test(post))
        throw new Error("Invalid existing Page post ID.");
    const page = post.split("_")[0];
    const options = { cache: "no-store" as const, redirect: "error" as const, signal: AbortSignal.timeout(20000) };
    const identity = record(await providerJson(await fetcher(`https://graph.facebook.com/${config.version}/${page}?fields=id,access_token`, { ...options, headers: { Authorization: `Bearer ${config.token}` } }), "Meta Page access"));
    if (identity.id !== page || typeof identity.access_token !== "string" || !identity.access_token) {
        throw new Error("Meta did not return authorized Page access for reviewing this post.");
    }
    const row = record(await providerJson(await fetcher(`https://graph.facebook.com/${config.version}/${post}?fields=id,message,updated_time,permalink_url,attachments{target,url,title,description,media_type,subattachments{target,url,title,description,media_type}}`, { ...options, signal: AbortSignal.timeout(20000), headers: { Authorization: `Bearer ${identity.access_token}` } }), "Meta existing Page post review"));
    if (row.id !== post || (!row.message && !row.attachments))
        throw new Error("Meta did not return reviewable content for the existing Page post.");
    return row;
}
