import { list,providerJson,record,text } from "./reporting";
import { fetchStorefrontProducts,type StorefrontProduct } from "./storefront-products";
const businessId = "377543279737783";
const catalogHosts = new Set(["poshakhfabrics.com", "www.poshakhfabrics.com", "row.poshakhfabrics.com"]);
type CatalogItem = {
    handle: string | null;
    availability: string | null;
    hasErrors: boolean | null;
};
export type CatalogComparison = {
    id: string;
    name: string;
    itemCount: number;
    matchingProducts: number;
    inStockProducts: number;
    unmatchedProducts: string[];
    unknownErrorItems: number;
};
async function metaPages(token: string, version: string, node: string, edge: string, fields: string, fetcher: typeof fetch): Promise<unknown[]> {
    if (!/^\d+$/.test(node) || !["owned_product_catalogs", "products", "product_sets"].includes(edge))
        throw new Error("Invalid catalog request.");
    const url = new URL(`https://graph.facebook.com/${version}/${node}/${edge}`);
    url.searchParams.set("fields", fields);
    url.searchParams.set("limit", "100");
    const rows: unknown[] = [], cursors = new Set<string>();
    for (let page = 0; page < 20; page++) {
        const response = await fetcher(url, { headers: { Authorization: `Bearer ${token}` }, cache: "no-store",
            redirect: "error", signal: AbortSignal.timeout(20000) });
        const data = record(await providerJson(response, `Meta catalog ${edge}`));
        rows.push(...list(data.data));
        if (rows.length > 2000)
            throw new Error("Catalog results exceed 2,000 entries. No partial comparison is shown.");
        if (data.paging == null || !record(data.paging).next)
            return rows;
        const cursor = text(record(record(data.paging).cursors).after);
        if (cursor.length > 2048 || cursors.has(cursor))
            throw new Error("Meta returned an invalid or repeated catalog cursor.");
        cursors.add(cursor);
        url.searchParams.set("after", cursor);
    }
    throw new Error("Catalog results exceed the 20-page limit. No partial comparison is shown.");
}
function itemHandle(value: unknown): string | null {
    if (typeof value !== "string")
        return null;
    try {
        const url = new URL(value);
        if (url.protocol !== "https:" || !catalogHosts.has(url.hostname) || url.username || url.password || url.port)
            return null;
        const match = /^\/(?:[a-z]{2}(?:-[a-z]{2})?\/)?products\/([a-z0-9][a-z0-9-]*)\/?$/i.exec(url.pathname);
        return match?.[1]?.toLowerCase() ?? null;
    }
    catch {
        return null;
    }
}
export function compareCatalogProducts(id: string, name: string, products: StorefrontProduct[], items: unknown[]): CatalogComparison {
    if (!/^\d+$/.test(id) || !name.trim())
        throw new Error("Meta returned an invalid catalog.");
    const seenItems = new Set<string>();
    const parsed: CatalogItem[] = items.map(raw => {
        const item = record(raw);
        const itemId = text(item.id);
        if (!/^\d+$/.test(itemId) || seenItems.has(itemId))
            throw new Error("Meta returned an invalid or duplicate catalog item.");
        seenItems.add(itemId);
        if (item.availability != null && typeof item.availability !== "string")
            throw new Error("Meta returned invalid catalog availability.");
        const hasErrors = item.errors == null ? null : list(item.errors).length > 0;
        return { handle: itemHandle(item.url), availability: typeof item.availability === "string" ? item.availability.toLowerCase() : null, hasErrors };
    });
    const handles = new Set(parsed.flatMap(item => item.handle ? [item.handle] : []));
    const stocked = new Set(parsed.flatMap(item => item.handle && item.availability === "in stock" ? [item.handle] : []));
    const availableProducts = products.filter(product => product.available);
    return {
        id, name, itemCount: parsed.length,
        matchingProducts: availableProducts.filter(product => handles.has(product.handle.toLowerCase())).length,
        inStockProducts: availableProducts.filter(product => stocked.has(product.handle.toLowerCase())).length,
        unmatchedProducts: availableProducts.filter(product => !handles.has(product.handle.toLowerCase())).map(product => product.title),
        unknownErrorItems: parsed.filter(item => item.hasErrors === null).length
    };
}
export async function loadStorefront(fetcher: typeof fetch = fetch) {
    const storefront: StorefrontProduct[] = [], seen = new Set<string>();
    for (let page = 1; page <= 100; page++) {
        const result = await fetchStorefrontProducts(page, fetcher);
        for (const product of result.products) {
            if (seen.has(product.id))
                throw new Error("The storefront changed during pagination; retry the comparison.");
            seen.add(product.id);
            storefront.push(product);
        }
        if (!result.hasMore)
            break;
        if (page === 100)
            throw new Error("Storefront results exceed the page limit. No partial comparison is shown.");
    }
    return storefront;
}
async function loadOwnedCatalogs(config: {
    token: string;
    version: string;
}, fetcher: typeof fetch) {
    const rawCatalogs = await metaPages(config.token, config.version, businessId, "owned_product_catalogs", "id,name", fetcher);
    if (rawCatalogs.length > 25)
        throw new Error("More than 25 catalogs were returned; narrow the catalog selection before comparing.");
    const catalogs = rawCatalogs.map(item => {
        const row = record(item), id = text(row.id), name = text(row.name);
        if (!/^\d+$/.test(id))
            throw new Error("Meta returned an invalid catalog ID.");
        return { id, name };
    });
    if (new Set(catalogs.map(catalog => catalog.id)).size !== catalogs.length)
        throw new Error("Meta returned duplicate catalog IDs.");
    return catalogs;
}
export async function inspectCatalogs(config: {
    token: string;
    version: string;
}, fetcher: typeof fetch = fetch) {
    const storefront = await loadStorefront(fetcher);
    const catalogs = await loadOwnedCatalogs(config, fetcher);
    const comparisons: CatalogComparison[] = [];
    for (const catalog of catalogs) {
        const items = await metaPages(config.token, config.version, catalog.id, "products", "id,url,availability,errors", fetcher);
        comparisons.push(compareCatalogProducts(catalog.id, catalog.name, storefront, items));
    }
    return { storefrontCount: storefront.length, availableCount: storefront.filter(product => product.available).length, catalogs: comparisons };
}
export async function inspectProductSets(config: {
    token: string;
    version: string;
}, catalogId: string, fetcher: typeof fetch = fetch) {
    if (!/^\d+$/.test(catalogId))
        throw new Error("Invalid catalog ID.");
    const [storefront, catalogs] = await Promise.all([loadStorefront(fetcher), loadOwnedCatalogs(config, fetcher)]);
    const catalog = catalogs.find(item => item.id === catalogId);
    if (!catalog)
        throw new Error("The catalog is not returned as owned by the Poshakh business.");
    const rows = await metaPages(config.token, config.version, catalogId, "product_sets", "id,name,product_count", fetcher);
    const sets = rows.map(item => {
        const row = record(item), id = text(row.id), name = text(row.name);
        if (!/^\d+$/.test(id))
            throw new Error("Meta returned an invalid product-set ID.");
        if (typeof row.product_count !== "number" || !Number.isSafeInteger(row.product_count) || row.product_count < 0) {
            throw new Error("Meta did not return valid product counts for every product set.");
        }
        return { id, name, count: row.product_count };
    });
    if (new Set(sets.map(set => set.id)).size !== sets.length)
        throw new Error("Meta returned duplicate product-set IDs.");
    const availableCount = storefront.filter(product => product.available).length;
    const candidates = availableCount ? sets.filter(set => set.count >= availableCount) : [];
    if (candidates.length > 25)
        throw new Error("More than 25 product sets could cover all available products; no partial product-set comparison is shown.");
    const comparisons: CatalogComparison[] = [];
    for (const set of candidates) {
        const items = await metaPages(config.token, config.version, set.id, "products", "id,url,availability,errors", fetcher);
        if (items.length !== set.count)
            throw new Error("A product-set count changed during comparison; retry the check.");
        comparisons.push(compareCatalogProducts(set.id, set.name, storefront, items));
    }
    return { catalog, availableCount, totalSets: sets.length, excludedSets: sets.length - candidates.length, sets: comparisons };
}
