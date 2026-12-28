import { loadStorefront } from "./catalog-check";
import { list,record,text,type Period } from "./reporting";
import { fetchShopifyOrderPages,type ShopifyConfig } from "./shopify";
import { storefrontProductUrl,type StorefrontProduct } from "./storefront-products";
const query = `query ProductDemand($after: String, $filter: String!) {
  shop { myshopifyDomain currencyCode }
  orders(first: 100, after: $after, sortKey: CREATED_AT, query: $filter) {
    nodes {
      cancelledAt displayFinancialStatus
      lineItems(first: 100) { nodes { quantity sku } pageInfo { hasNextPage } }
    }
    pageInfo { hasNextPage endCursor }
  }
}`;
export type ProductDemand = {
    id: string;
    title: string;
    url: string;
    orders: number;
    units: number;
};
export function collectProductDemand(rawOrders: unknown[], products: StorefrontProduct[], totals: Map<string, ProductDemand>) {
    const skuProducts = new Map<string, Set<string>>();
    const byId = new Map(products.map(product => [product.id, product]));
    for (const product of products)
        for (const sku of product.skus ?? []) {
            const ids = skuProducts.get(sku) ?? new Set<string>();
            ids.add(product.id);
            skuProducts.set(sku, ids);
        }
    let unmatchedLines = 0;
    for (const raw of rawOrders) {
        const order = record(raw);
        if (order.cancelledAt !== null) {
            text(order.cancelledAt);
            continue;
        }
        if (!["PAID", "PARTIALLY_REFUNDED", "REFUNDED"].includes(text(order.displayFinancialStatus)))
            continue;
        const lines = record(order.lineItems), pageInfo = record(lines.pageInfo);
        if (pageInfo.hasNextPage !== false)
            throw new Error("An order has more than 100 line items or invalid pagination; product demand is incomplete.");
        const orderProducts = new Set<string>();
        for (const item of list(lines.nodes)) {
            const line = record(item), quantity = line.quantity;
            if (typeof quantity !== "number" || !Number.isSafeInteger(quantity) || quantity <= 0)
                throw new Error("Shopify returned an invalid original line-item quantity.");
            if (line.sku !== null && typeof line.sku !== "string")
                throw new Error("Shopify returned an invalid line-item SKU.");
            const sku = typeof line.sku === "string" ? line.sku.trim() : "";
            const ids = skuProducts.get(sku);
            if (!sku || !ids || ids.size !== 1) {
                unmatchedLines++;
                continue;
            }
            const product = byId.get([...ids][0]!);
            if (!product || !product.available) {
                unmatchedLines++;
                continue;
            }
            const total = totals.get(product.id) ?? { id: product.id, title: product.title, url: storefrontProductUrl(product.handle), orders: 0, units: 0 };
            total.units += quantity;
            if (!orderProducts.has(product.id)) {
                total.orders++;
                orderProducts.add(product.id);
            }
            totals.set(product.id, total);
        }
    }
    return unmatchedLines;
}
export async function fetchProductDemand(config: ShopifyConfig, period: Period, fetcher: typeof fetch = fetch) {
    const products = await loadStorefront(fetcher), totals = new Map<string, ProductDemand>();
    let unmatchedLines = 0, currency = "";
    await fetchShopifyOrderPages(config, period, query, data => {
        const shop = record(data.shop), domain = text(shop.myshopifyDomain), returnedCurrency = text(shop.currencyCode);
        if (domain.toLowerCase() !== config.domain)
            throw new Error("Shopify returned a different store than requested.");
        if (currency && currency !== returnedCurrency)
            throw new Error("Shopify currency changed between product-demand pages.");
        currency = returnedCurrency;
        unmatchedLines += collectProductDemand(list(record(data.orders).nodes), products, totals);
    }, fetcher);
    return { products: [...totals.values()].sort((a, b) => b.orders - a.orders || b.units - a.units || a.id.localeCompare(b.id)),
        unmatchedLines, availableProducts: products.filter(product => product.available).length, period, currency };
}
