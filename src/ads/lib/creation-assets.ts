import { fetchMetaRows,type MetaConfig } from "./meta";
import { record,text } from "./reporting";
export type Asset = {
    id: string;
    name: string;
};
export type AssetResult = {
    status: "connected";
    assets: Asset[];
} | {
    status: "error";
    message: string;
};
export type CreationAssets = {
    pixels: AssetResult;
    pages: AssetResult;
};
export async function fetchCreationAssets(config: MetaConfig, account: string, fetcher: typeof fetch = fetch): Promise<CreationAssets> {
    async function load(edge: string, label: string): Promise<AssetResult> {
        try {
            const rows = await fetchMetaRows(config, account, edge, { fields: "id,name" }, fetcher);
            const seen = new Set<string>();
            const assets = rows.map(item => {
                const row = record(item), id = text(row.id);
                if (!/^\d{1,30}$/.test(id) || seen.has(id))
                    throw new Error(`Meta returned an invalid or duplicate ${label} ID.`);
                if (row.name != null && typeof row.name !== "string")
                    throw new Error(`Meta returned an invalid ${label} name.`);
                const name = typeof row.name === "string" && row.name.trim() ? row.name : `(Unnamed ${label === "Pages" ? "Page" : "pixel"})`;
                seen.add(id);
                return { id, name };
            });
            return { status: "connected", assets };
        }
        catch (issue) {
            console.error("Meta creation asset lookup failed", { type: issue instanceof Error ? issue.name : "Unknown", label });
            return { status: "error", message: issue instanceof Error && !["TypeError", "SyntaxError", "AbortError", "TimeoutError"].includes(issue.name)
                    ? issue.message : `Meta could not retrieve ${label}. Retry and check the connection.` };
        }
    }
    const [pixels, pages] = await Promise.all([
        load("adspixels", "pixels"), load("promote_pages", "Pages")
    ]);
    return { pixels, pages };
}
