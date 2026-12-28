import { list,record } from "./reporting";
export type CreationPermissions = {
    adsManagement: boolean;
    pagesReadEngagement: boolean;
};
export async function fetchCreationPermissions(config: {
    token: string;
    version: string;
}, fetcher: typeof fetch = fetch): Promise<CreationPermissions> {
    const response = await fetcher(`https://graph.facebook.com/${config.version}/me/permissions`, {
        headers: { Authorization: `Bearer ${config.token}` }, cache: "no-store",
        redirect: "error", signal: AbortSignal.timeout(20000)
    });
    if (!response.ok)
        throw new Error(`Meta could not check token permissions (HTTP ${response.status}).`);
    const payload = record(await response.json());
    if (!Array.isArray(payload.data))
        throw new Error("Meta did not return a valid permissions list.");
    const permissions = list(payload.data).map(record);
    if (permissions.some(item => typeof item.permission !== "string" || typeof item.status !== "string") ||
        (payload.paging != null && record(payload.paging).next))
        throw new Error("Meta returned an incomplete or invalid permissions list.");
    const granted = new Set(permissions
        .filter(item => item.status === "granted")
        .map(item => item.permission));
    return { adsManagement: granted.has("ads_management"), pagesReadEngagement: granted.has("pages_read_engagement") };
}
