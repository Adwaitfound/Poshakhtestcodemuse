import { creationAccounts } from "./campaign-create";
import { list,providerJson,record,text } from "./reporting";
export type CreativeLibraryPage = {
    assets: {
        id: string;
        name: string;
    }[];
    nextCursor: string | null;
};
export async function fetchCreativeLibraryPage(config: {
    token: string;
    version: string;
}, account: string, cursor: string, fetcher: typeof fetch = fetch): Promise<CreativeLibraryPage> {
    if (!creationAccounts.some(id => id === account))
        throw new Error("Choose an approved ad account.");
    if (cursor.length > 2048 || /[\u0000-\u001f\u007f]/.test(cursor))
        throw new Error("Invalid creative page cursor.");
    const url = new URL(`https://graph.facebook.com/${config.version}/act_${account}/adcreatives`);
    url.searchParams.set("fields", "id,name");
    url.searchParams.set("limit", "50");
    if (cursor)
        url.searchParams.set("after", cursor);
    const response = await fetcher(url, {
        headers: { Authorization: `Bearer ${config.token}` }, cache: "no-store",
        redirect: "error", signal: AbortSignal.timeout(20000)
    });
    const payload = record(await providerJson(response, "Meta creative library"));
    const rows = list(payload.data);
    if (rows.length > 50)
        throw new Error("Meta returned too many creatives for one page.");
    const seen = new Set<string>();
    const assets = rows.map(item => {
        const row = record(item), id = text(row.id);
        if (!/^\d{1,30}$/.test(id) || seen.has(id))
            throw new Error("Meta returned an invalid or duplicate creative ID.");
        seen.add(id);
        if (row.name != null && typeof row.name !== "string")
            throw new Error("Meta returned an invalid creative name.");
        return { id, name: typeof row.name === "string" && row.name.trim() ? row.name : "(Unnamed creative)" };
    });
    const paging = payload.paging == null ? null : record(payload.paging);
    let nextCursor: string | null = null;
    if (paging?.next) {
        nextCursor = text(record(paging.cursors).after);
        if (nextCursor.length > 2048 || /[\u0000-\u001f\u007f]/.test(nextCursor) || nextCursor === cursor) {
            throw new Error("Meta returned an invalid or repeated creative page cursor.");
        }
    }
    return { assets, nextCursor };
}
