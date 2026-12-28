import type { AudienceRow } from "./audience";
import type { ShopifyRegion } from "./shopify";
export type RegionComparison = {
    label: string;
    meta: AudienceRow | null;
    shopify: ShopifyRegion | null;
    match: "matched" | "meta-only" | "shopify-only" | "ambiguous";
};
function key(name: string) {
    return name.trim().replace(/\s+/g, " ").toLocaleLowerCase("en-US");
}
export function compareIndiaRegions(meta: AudienceRow[], shopify: ShopifyRegion[]): RegionComparison[] {
    const grouped = new Map<string, {
        meta: AudienceRow[];
        shopify: ShopifyRegion[];
    }>();
    for (const row of meta) {
        if (row.dimensions[0]?.toUpperCase() !== "IN" || !row.dimensions[1])
            continue;
        const name = key(row.dimensions[1]);
        const entry = grouped.get(name) ?? { meta: [], shopify: [] };
        entry.meta.push(row);
        grouped.set(name, entry);
    }
    for (const row of shopify) {
        if (row.country.toUpperCase() !== "IN")
            continue;
        const name = key(row.region);
        const entry = grouped.get(name) ?? { meta: [], shopify: [] };
        entry.shopify.push(row);
        grouped.set(name, entry);
    }
    const result: RegionComparison[] = [];
    for (const entry of grouped.values()) {
        if (entry.meta.length > 1 || entry.shopify.length > 1) {
            for (const row of entry.meta)
                result.push({ label: row.dimensions[1] ?? "Unknown", meta: row, shopify: null, match: "ambiguous" });
            for (const row of entry.shopify)
                result.push({ label: row.region, meta: null, shopify: row, match: "ambiguous" });
            continue;
        }
        const metaRow = entry.meta[0] ?? null;
        const shopRow = entry.shopify[0] ?? null;
        result.push({
            label: metaRow?.dimensions[1] ?? shopRow?.region ?? "Unknown",
            meta: metaRow, shopify: shopRow,
            match: metaRow && shopRow ? "matched" : metaRow ? "meta-only" : "shopify-only"
        });
    }
    return result.sort((a, b) => (b.shopify?.orders ?? 0) - (a.shopify?.orders ?? 0) || (b.meta?.spend ?? 0) - (a.meta?.spend ?? 0));
}
