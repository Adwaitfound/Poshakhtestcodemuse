import { list,providerJson,record,text } from "./reporting";
export async function fetchMetaCreativePreview(config: {
    token: string;
    version: string;
    ids: readonly string[];
}, account: string, creativeId: string, fetcher: typeof fetch = fetch): Promise<string> {
    if (!config.ids.includes(account) || !/^\d{1,30}$/.test(account) || !/^\d{1,30}$/.test(creativeId)) {
        throw new Error("Choose an available account and valid creative ID.");
    }
    const options = { headers: { Authorization: `Bearer ${config.token}` }, cache: "no-store" as const,
        redirect: "error" as const, signal: AbortSignal.timeout(20000) };
    const creative = record(await providerJson(await fetcher(`https://graph.facebook.com/${config.version}/${creativeId}?fields=id,account_id`, options), "Meta creative"));
    if (text(creative.id) !== creativeId || text(creative.account_id) !== account) {
        throw new Error("Meta did not confirm this creative belongs to the selected account.");
    }
    const result = record(await providerJson(await fetcher(`https://graph.facebook.com/${config.version}/${creativeId}/previews?ad_format=MOBILE_FEED_STANDARD`, options), "Meta creative preview"));
    const previews = list(result.data);
    if (previews.length !== 1)
        throw new Error("Meta did not return one preview for this creative.");
    const body = text(record(previews[0]).body);
    const match = /^<iframe\s+src="([^"]+)"[^>]*><\/iframe>$/i.exec(body.trim());
    if (!match || body.length > 20000)
        throw new Error("Meta returned an unsupported preview format.");
    const src = match[1]!.replaceAll("&amp;", "&");
    let url: URL;
    try {
        url = new URL(src);
    }
    catch {
        throw new Error("Meta returned an invalid preview address.");
    }
    if (url.protocol !== "https:" || !["www.facebook.com", "business.facebook.com"].includes(url.hostname) ||
        url.port || url.username || url.password || url.pathname !== "/ads/api/preview_iframe.php" ||
        [...url.searchParams.keys()].some(key => /token|secret|password/i.test(key))) {
        throw new Error("Meta returned an unsafe preview address.");
    }
    return url.toString();
}
