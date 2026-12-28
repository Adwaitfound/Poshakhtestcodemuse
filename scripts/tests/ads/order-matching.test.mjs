import { test } from "node:test";
import assert from "node:assert/strict";
import { collectOrderMatches, newMatchSummary } from "../../../src/ads/lib/order-matching.ts";
import { fetchOrderAttribution } from "../../../src/ads/lib/order-attribution.ts";
const campaigns = new Map([
    ["10", { id: "10", name: "One", accountId: "1" }],
    ["11", { id: "11", name: "Two", accountId: "2" }]
]);
const ads = new Map([
    ["20", { id: "20", campaignId: "10", accountId: "1", name: "Ad one" }],
    ["21", { id: "21", campaignId: "11", accountId: "2", name: "Ad two" }]
]);
const order = (attrs, first = null, last = null) => ({
    cancelledAt: null, displayFinancialStatus: "PAID",
    totalPriceSet: { shopMoney: { amount: "100", currencyCode: "INR" } },
    shippingAddress: { countryCodeV2: "IN", province: "Karnataka" },
    customAttributes: attrs, customerJourneySummary: { ready: true, firstVisit: first, lastVisit: last }
});
const visit = (campaign, content) => ({ utmParameters: { campaign, content } });
test("exact UTM IDs match once per order and distinguish ad from campaign-only", () => {
    const summary = newMatchSummary();
    collectOrderMatches(summary, order([{ key: "utm_campaign", value: "10" }, { key: "utm_content", value: "20" }], visit("10", "20")), "INR", campaigns, ads);
    collectOrderMatches(summary, order([{ key: "utm_campaign", value: "10" }]), "INR", campaigns, ads);
    collectOrderMatches(summary, order([{ key: "utm_content", value: "20" }]), "INR", campaigns, ads);
    assert.equal(summary.totalOrders, 3);
    assert.equal(summary.matchedOrders, 3);
    assert.equal(summary.groups.length, 2);
    assert.equal(summary.groups.find(g => g.ad)?.orders, 2);
    assert.equal(summary.groups.find(g => !g.ad)?.orders, 1);
    assert.equal(summary.totalValue, 300);
    assert.equal(summary.regions[0]?.orders, 3);
});
test("cross-touchpoint conflicts, incompatible IDs and unknown numeric IDs are never assigned", () => {
    const summary = newMatchSummary();
    collectOrderMatches(summary, order([], visit("10", "20"), visit("11", "21")), "INR", campaigns, ads);
    collectOrderMatches(summary, order([{ key: "utm_campaign", value: "10" }, { key: "utm_content", value: "21" }]), "INR", campaigns, ads);
    collectOrderMatches(summary, order([{ key: "utm_campaign", value: "10" }, { key: "utm_content", value: "999" }]), "INR", campaigns, ads);
    collectOrderMatches(summary, order([{ key: "utm_campaign", value: "a campaign name" }]), "INR", campaigns, ads);
    assert.equal(summary.ambiguousOrders, 2);
    assert.equal(summary.unmatchedOrders, 2);
    assert.equal(summary.unmatchedNumericOrders, 1);
    assert.equal(summary.matchedOrders, 0);
});
test("cancelled and pending orders are excluded and invalid response fields are errors", () => {
    const summary = newMatchSummary();
    collectOrderMatches(summary, { ...order([]), cancelledAt: "2026-10-12" }, "INR", campaigns, ads);
    collectOrderMatches(summary, { ...order([]), displayFinancialStatus: "PENDING" }, "INR", campaigns, ads);
    assert.equal(summary.totalOrders, 0);
    const malformed = { ...order([]), customerJourneySummary: undefined };
    assert.throws(() => collectOrderMatches(summary, malformed, "INR", campaigns, ads), /invalid object/);
    assert.throws(() => collectOrderMatches(summary, order([]), "USD", campaigns, ads), /currency/);
});
test("provider query is bounded, read-only and does not request order identity or contact fields", async () => {
    const meta = { token: "meta-test", version: "v99.0", ids: ["1", "2", "3"] };
    const shop = { domain: "test.myshopify.com", version: "2026-10", token: "shop-test" };
    const period = { since: "2026-10-14", until: "2026-11-12" };
    const json = (value) => new Response(JSON.stringify(value));
    const fetcher = async (input, init) => {
        const url = new URL(String(input));
        if (url.hostname === "graph.facebook.com") {
            assert.equal(init?.method, undefined);
            assert.equal(init?.cache, "no-store");
            assert.equal(new Headers(init?.headers).get("Authorization"), "Bearer meta-test");
            const account = url.pathname.split("/")[2];
            if (account !== "act_1")
                return json({ data: [] });
            return json({ data: url.pathname.endsWith("/campaigns")
                    ? [{ id: "10", name: "One" }] : [{ id: "20", name: "Ad", campaign_id: "10" }] });
        }
        assert.equal(url.hostname, shop.domain);
        assert.equal(init?.method, "POST");
        const body = JSON.parse(String(init?.body));
        assert.match(body.query, /customerJourneySummary/);
        assert.doesNotMatch(body.query, /\b(email|phone|address1|address2|name|landingPage|id)\b/);
        return json({ data: { shop: { myshopifyDomain: shop.domain, currencyCode: "INR" },
                orders: { nodes: [order([{ key: "utm_campaign", value: "10" }, { key: "utm_content", value: "20" }])],
                    pageInfo: { hasNextPage: false, endCursor: null } } } });
    };
    const report = await fetchOrderAttribution(meta, shop, period, fetcher);
    assert.equal(report.summary.matchedOrders, 1);
    assert.equal(report.summary.groups[0]?.value, 100);
});
