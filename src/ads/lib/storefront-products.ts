import { list,providerJson,record,text } from "./reporting";
export type StorefrontProduct = {
    id: string;
    title: string;
    handle: string;
    available: boolean;
    skus?: string[];
};
export type StorefrontProductPage = {
    products: StorefrontProduct[];
    hasMore: boolean;
};
const storefront = "https://poshakhfabrics.com";
export async function fetchStorefrontProducts(page: number, fetcher: typeof fetch = fetch): Promise<StorefrontProductPage> {
    if (!Number.isInteger(page) || page < 1 || page > 100)
        throw new Error("Choose a valid storefront page between 1 and 100.");
    const url = new URL("/products.json", storefront);
    url.searchParams.set("limit", "50");
    url.searchParams.set("page", String(page));
    const response = await fetcher(url, { cache: "no-store", redirect: "error", signal: AbortSignal.timeout(20000) });
    const payload = record(await providerJson(response, "Storefront products"));
    const rows = list(payload.products);
    if (rows.length > 50)
        throw new Error("The storefront returned an invalid product page.");
    const seen = new Set<string>();
    const products = rows.map(item => {
        const row = record(item), id = String(row.id), title = text(row.title), handle = text(row.handle);
        if (!/^\d{1,30}$/.test(id) || seen.has(id) || !/^[a-z0-9][a-z0-9-]*$/.test(handle)) {
            throw new Error("The storefront returned an invalid or duplicate product.");
        }
        seen.add(id);
        const variants = list(row.variants);
        if (variants.length === 0 || variants.some(variant => typeof record(variant).available !== "boolean")) {
            throw new Error("The storefront did not provide valid product availability.");
        }
        const skus = variants.flatMap(variant => {
            const sku = record(variant).sku;
            if (sku === undefined || sku === null || sku === "")
                return [];
            if (typeof sku !== "string" || sku.length > 255)
                throw new Error("The storefront returned an invalid SKU.");
            return sku.trim() ? [sku.trim()] : [];
        });
        return { id, title, handle, available: variants.some(variant => record(variant).available === true),
            ...(skus.length ? { skus } : {}) };
    });
    return { products, hasMore: rows.length === 50 };
}
export function storefrontProductUrl(handle: string) {
    if (!/^[a-z0-9][a-z0-9-]*$/.test(handle))
        throw new Error("Invalid product handle.");
    return `${storefront}/products/${handle}`;
}
