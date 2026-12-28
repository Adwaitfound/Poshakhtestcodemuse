import { amount,list,record,text } from "./reporting";
export type MetaAdRef = {
    id: string;
    campaignId: string;
    accountId: string;
    name: string;
};
export type MetaCampaignRef = {
    id: string;
    accountId: string;
    name: string;
};
export type MatchGroup = {
    campaign: MetaCampaignRef;
    ad: MetaAdRef | null;
    orders: number;
    value: number;
};
export type MatchedRegion = {
    accountId: string;
    country: string | null;
    region: string | null;
    orders: number;
    value: number;
};
export type MatchSummary = {
    totalOrders: number;
    totalValue: number;
    matchedOrders: number;
    unmatchedOrders: number;
    ambiguousOrders: number;
    unmatchedNumericOrders: number;
    groups: MatchGroup[];
    regions: MatchedRegion[];
};
const fieldName = (key: string) => key.toLowerCase().replace(/[^a-z0-9]/g, "");
export function newMatchSummary(): MatchSummary {
    return { totalOrders: 0, totalValue: 0, matchedOrders: 0, unmatchedOrders: 0, ambiguousOrders: 0, unmatchedNumericOrders: 0, groups: [], regions: [] };
}
export function collectOrderMatches(summary: MatchSummary, raw: unknown, currency: string, campaigns: Map<string, MetaCampaignRef>, ads: Map<string, MetaAdRef>) {
    const order = record(raw);
    if (order.cancelledAt !== null) {
        text(order.cancelledAt);
        return;
    }
    if (!["PAID", "PARTIALLY_REFUNDED", "REFUNDED"].includes(text(order.displayFinancialStatus)))
        return;
    const money = record(record(order.totalPriceSet).shopMoney);
    if (text(money.currencyCode) !== currency)
        throw new Error("Shopify order currency does not match the store currency.");
    const value = amount(money.amount);
    if (order.shippingAddress === undefined)
        throw new Error("Shopify did not return the requested shipping region.");
    const address = order.shippingAddress === null ? null : record(order.shippingAddress);
    if (address && (address.countryCodeV2 === undefined || address.province === undefined))
        throw new Error("Shopify did not return the requested shipping country and region.");
    if (address && address.countryCodeV2 !== null && typeof address.countryCodeV2 !== "string")
        throw new Error("Shopify returned an invalid country.");
    if (address && address.province !== null && typeof address.province !== "string")
        throw new Error("Shopify returned an invalid region.");
    const country = typeof address?.countryCodeV2 === "string" ? address.countryCodeV2.trim().toUpperCase() || null : null;
    const region = typeof address?.province === "string" ? address.province.trim() || null : null;
    const candidates = { campaign: new Set<string>(), ad: new Set<string>() };
    function add(key: string, value: unknown) {
        if (typeof value !== "string" || !/^\d+$/.test(value.trim()))
            return;
        const field = fieldName(key);
        if (field === "utmcampaign" || field === "campaignid")
            candidates.campaign.add(value.trim());
        if (field === "utmcontent" || field === "adid")
            candidates.ad.add(value.trim());
    }
    for (const rawAttribute of list(order.customAttributes)) {
        const attr = record(rawAttribute);
        add(text(attr.key), attr.value);
    }
    const journey = order.customerJourneySummary === null ? null : record(order.customerJourneySummary);
    if (journey) {
        if (typeof journey.ready !== "boolean")
            throw new Error("Shopify returned an invalid customer journey status.");
        for (const name of ["firstVisit", "lastVisit"]) {
            if (journey[name] === null)
                continue;
            const visit = record(journey[name]);
            if (visit.utmParameters === null)
                continue;
            const utm = record(visit.utmParameters);
            add("utm_campaign", utm.campaign);
            add("utm_content", utm.content);
        }
    }
    summary.totalOrders++;
    summary.totalValue += value;
    if (candidates.campaign.size > 1 || candidates.ad.size > 1) {
        summary.ambiguousOrders++;
        return;
    }
    const campaignId = [...candidates.campaign][0];
    const adId = [...candidates.ad][0];
    const ad = adId ? ads.get(adId) : undefined;
    const campaign = campaignId ? campaigns.get(campaignId) : ad ? campaigns.get(ad.campaignId) : undefined;
    if ((campaignId && !campaign) || (adId && !ad)) {
        summary.unmatchedNumericOrders++;
        summary.unmatchedOrders++;
        return;
    }
    if (campaign && ad && (ad.campaignId !== campaign.id || ad.accountId !== campaign.accountId)) {
        summary.ambiguousOrders++;
        return;
    }
    if (!campaign) {
        summary.unmatchedOrders++;
        return;
    }
    const existing = summary.groups.find(group => group.campaign.id === campaign.id && group.ad?.id === ad?.id);
    if (existing) {
        existing.orders++;
        existing.value += value;
    }
    else
        summary.groups.push({ campaign, ad: ad ?? null, orders: 1, value });
    const regional = summary.regions.find(item => item.accountId === campaign.accountId && item.country === country && item.region?.toLowerCase() === region?.toLowerCase());
    if (regional) {
        regional.orders++;
        regional.value += value;
    }
    else
        summary.regions.push({ accountId: campaign.accountId, country, region, orders: 1, value });
    summary.matchedOrders++;
}
