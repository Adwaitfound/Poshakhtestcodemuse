import { fetchMetaRows,type MetaConfig } from "./meta";
import { collectOrderMatches,newMatchSummary,type MatchSummary,type MetaAdRef,type MetaCampaignRef } from "./order-matching";
import { list,record,text,type Period } from "./reporting";
import { fetchShopifyOrderPages,type ShopifyConfig } from "./shopify";
const query = `query AttributionOrders($after: String, $filter: String!) {
  shop { myshopifyDomain currencyCode }
  orders(first: 100, after: $after, sortKey: CREATED_AT, query: $filter) {
    nodes {
      cancelledAt displayFinancialStatus totalPriceSet { shopMoney { amount currencyCode } }
      shippingAddress { countryCodeV2 province }
      customAttributes { key value }
      customerJourneySummary { ready firstVisit { utmParameters { campaign content } } lastVisit { utmParameters { campaign content } } }
    }
    pageInfo { hasNextPage endCursor }
  }
}`;
export async function fetchOrderAttribution(meta: MetaConfig, shop: ShopifyConfig, period: Period, fetcher: typeof fetch = fetch): Promise<{
    summary: MatchSummary;
    currency: string;
}> {
    const statuses = ["ACTIVE", "PAUSED", "DELETED", "ARCHIVED", "CAMPAIGN_PAUSED", "ADSET_PAUSED", "PENDING_REVIEW",
        "DISAPPROVED", "PREAPPROVED", "PENDING_BILLING_INFO", "IN_PROCESS", "WITH_ISSUES"];
    const filtering = JSON.stringify([{ field: "effective_status", operator: "IN", value: statuses }]);
    const campaigns = new Map<string, MetaCampaignRef>();
    const ads = new Map<string, MetaAdRef>();
    await Promise.all(meta.ids.map(async (accountId) => {
        const [campaignRows, adRows] = await Promise.all([
            fetchMetaRows(meta, accountId, "campaigns", { fields: "id,name", filtering }, fetcher),
            fetchMetaRows(meta, accountId, "ads", { fields: "id,name,campaign_id", filtering }, fetcher)
        ]);
        for (const item of campaignRows) {
            const row = record(item), id = text(row.id);
            if (!/^\d+$/.test(id) || campaigns.has(id))
                throw new Error("Meta returned an invalid or duplicate campaign ID.");
            campaigns.set(id, { id, accountId, name: text(row.name) });
        }
        for (const item of adRows) {
            const row = record(item), id = text(row.id), campaignId = text(row.campaign_id);
            if (!/^\d+$/.test(id) || !/^\d+$/.test(campaignId) || ads.has(id))
                throw new Error("Meta returned an invalid or duplicate ad ID.");
            ads.set(id, { id, campaignId, accountId, name: text(row.name) });
        }
    }));
    const summary = newMatchSummary();
    let currency: string | null = null;
    await fetchShopifyOrderPages(shop, period, query, data => {
        const store = record(data.shop);
        if (text(store.myshopifyDomain).toLowerCase() !== shop.domain)
            throw new Error("Shopify returned a different store than requested.");
        const currentCurrency = text(store.currencyCode);
        if (currency && currency !== currentCurrency)
            throw new Error("Shopify returned inconsistent store currencies.");
        currency = currentCurrency;
        for (const order of list(record(data.orders).nodes))
            collectOrderMatches(summary, order, currentCurrency, campaigns, ads);
    }, fetcher);
    if (!currency)
        throw new Error("Shopify did not return the store currency.");
    return { summary, currency };
}
