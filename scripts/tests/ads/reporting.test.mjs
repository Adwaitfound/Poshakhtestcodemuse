import { test } from "node:test";
import assert from "node:assert/strict";
import { amount, comparisonGate, reportingPeriod } from "../../../src/ads/lib/reporting.ts";
import { fetchMetaAccount, metaConfig, parseMetaReport } from "../../../src/ads/lib/meta.ts";
import { fetchShopify, getShopifyToken, shopifyConfig } from "../../../src/ads/lib/shopify.ts";
const period = { since: "2026-10-14", until: "2026-11-12" };
const metadata = { id: "act_1", name: "Account One", currency: "INR", timezone_name: "Asia/Kolkata", account_status: 1 };
const insights = {
    data: [{
            spend: "1000",
            actions: [
                { action_type: "purchase", value: "30" },
                { action_type: "omni_purchase", value: "30" },
                { action_type: "offsite_conversion.fb_pixel_purchase", value: "10" }
            ],
            action_values: [{ action_type: "offsite_conversion.fb_pixel_purchase", value: "4000" }]
        }]
};
const config = { token: "test-token", version: "v99.0", ids: ["1", "2", "3"] };
function shopPayload(hasNextPage = false, endCursor = null) {
    return {
        data: {
            shop: { myshopifyDomain: "test.myshopify.com", currencyCode: "INR", ianaTimezone: "Asia/Kolkata" },
            orders: {
                nodes: [
                    { cancelledAt: null, displayFinancialStatus: "PAID", totalPriceSet: { shopMoney: { amount: "500", currencyCode: "INR" } } },
                    { cancelledAt: "2026-11-01", displayFinancialStatus: "PAID", totalPriceSet: { shopMoney: { amount: "1000", currencyCode: "INR" } } },
                    { cancelledAt: null, displayFinancialStatus: "PENDING", totalPriceSet: { shopMoney: { amount: "1000", currencyCode: "INR" } } },
                    { cancelledAt: null, displayFinancialStatus: "REFUNDED", totalPriceSet: { shopMoney: { amount: "200", currencyCode: "INR" } } }
                ],
                pageInfo: { hasNextPage, endCursor }
            }
        }
    };
}
const shopConfig = { domain: "test.myshopify.com", token: "shop-test", version: "2026-10" };
function json(value, status = 200) {
    return new Response(JSON.stringify(value), { status, headers: { "Content-Type": "application/json" } });
}
test("period is exactly 30 complete UTC dates, including year and leap boundaries", () => {
    assert.deepEqual(reportingPeriod(new Date("2026-11-13T23:59:00Z")), period);
    assert.deepEqual(reportingPeriod(new Date("2026-01-01T00:00:00Z")), { since: "2025-12-02", until: "2025-12-31" });
    assert.deepEqual(reportingPeriod(new Date("2024-03-01T00:00:00Z")), { since: "2024-01-31", until: "2024-02-29" });
});
test("Meta requires exactly three distinct numeric accounts and complete configuration", () => {
    assert.equal(metaConfig({}), null);
    assert.throws(() => metaConfig({ META_ACCESS_TOKEN: "x" }), /incomplete/);
    for (const ids of ["1,2", "1,2,2", "act_1,2,3", "1,2,3,4"]) {
        assert.throws(() => metaConfig({ META_ACCESS_TOKEN: "x", META_API_VERSION: "v99.0", META_ACCOUNT_IDS: ids }), /three/);
    }
    assert.deepEqual(metaConfig({ META_ACCESS_TOKEN: "x", META_API_VERSION: "v99.0", META_ACCOUNT_IDS: "1, 2, 3" })?.ids, ["1", "2", "3"]);
});
test("website purchases are not double-counted with aggregate purchase actions", () => {
    const report = parseMetaReport("1", metadata, insights);
    assert.equal(report.purchases, 10);
    assert.equal(report.purchaseValue, 4000);
    assert.equal(report.roas, 4);
    assert.equal(report.cpa, 100);
});
test("empty account activity is zero, while undefined ratios stay unavailable", () => {
    const report = parseMetaReport("1", metadata, { data: [] });
    assert.equal(report.spend, 0);
    assert.equal(report.purchases, 0);
    assert.equal(report.cpa, null);
    assert.equal(report.roas, null);
    assert.equal(parseMetaReport("1", metadata, { data: [{ spend: "100" }] }).roas, 0);
});
test("malformed data never becomes a success-shaped empty report", () => {
    assert.throws(() => parseMetaReport("2", metadata, insights), /different account/);
    assert.throws(() => parseMetaReport("1", metadata, {}), /invalid list/);
    assert.throws(() => parseMetaReport("1", metadata, { data: [{ spend: "-1" }] }), /invalid number/);
    assert.throws(() => parseMetaReport("1", metadata, { data: [{ spend: "abc" }] }), /invalid number/);
    assert.throws(() => parseMetaReport("1", metadata, { data: [{}, {}] }), /one account-level/);
    assert.throws(() => amount(null), /missing numeric/);
    assert.throws(() => amount(Infinity), /invalid number/);
});
test("Meta uses read-only GETs, bearer headers, no-store and explicit attribution", async () => {
    const calls = [];
    const fetcher = async (input, init) => {
        const url = String(input);
        calls.push(url);
        assert.equal(init?.method, undefined);
        assert.equal(init?.cache, "no-store");
        assert.equal(init?.redirect, "error");
        assert.equal(new Headers(init?.headers).get("Authorization"), "Bearer test-token");
        assert.ok(!url.includes("test-token"));
        if (url.includes("/insights?")) {
            const params = new URL(url).searchParams;
            assert.equal(params.get("action_report_time"), "impression");
            assert.deepEqual(JSON.parse(params.get("action_attribution_windows")), ["7d_click", "1d_view"]);
            assert.deepEqual(JSON.parse(params.get("time_range")), period);
            return json(insights);
        }
        return json(metadata);
    };
    await fetchMetaAccount(config, "1", period, fetcher);
    assert.equal(calls.length, 2);
    await assert.rejects(fetchMetaAccount(config, "4", period, fetcher), /allowlist/);
});
test("Meta errors are explicit and never expose upstream response bodies", async () => {
    await assert.rejects(fetchMetaAccount(config, "1", period, async () => json({ error: "secret" }, 403)), error => error instanceof Error && error.message.includes("403") && !error.message.includes("secret"));
});
test("comparison stays locked and flags currency, timezone, status and limited evidence", () => {
    const account = parseMetaReport("1", metadata, insights);
    const reasons = comparisonGate([account, { ...account, id: "2", currency: "USD", timezone: "UTC", status: 2 }]);
    assert.ok(reasons.some(reason => reason.includes("All three")));
    assert.ok(reasons.some(reason => reason.includes("Currencies")));
    assert.ok(reasons.some(reason => reason.includes("time zones")));
    assert.ok(reasons.some(reason => reason.includes("not active")));
    assert.ok(reasons.some(reason => reason.includes("fewer than 20")));
    assert.ok(reasons.some(reason => reason.includes("locked")));
});
test("Shopify domain validation prevents arbitrary hosts and incomplete setup", () => {
    assert.equal(shopifyConfig({ SHOPIFY_API_VERSION: "2026-10" }), null);
    for (const domain of ["https://test.myshopify.com", "test.myshopify.com.evil.com", "localhost", "test.myshopify.com/path"]) {
        assert.throws(() => shopifyConfig({ SHOPIFY_STORE_DOMAIN: domain, SHOPIFY_ADMIN_ACCESS_TOKEN: "x", SHOPIFY_API_VERSION: "2026-10" }), /domain/);
    }
    assert.throws(() => shopifyConfig({ SHOPIFY_STORE_DOMAIN: "test.myshopify.com" }), /incomplete/);
    assert.throws(() => shopifyConfig({
        SHOPIFY_STORE_DOMAIN: "test.myshopify.com", SHOPIFY_API_VERSION: "2026-10",
        SHOPIFY_ADMIN_ACCESS_TOKEN: "x", SHOPIFY_CLIENT_ID: "id", SHOPIFY_CLIENT_SECRET: "secret"
    }), /conflicting/);
});
test("Shopify client credentials obtain and reuse a read-only token", async () => {
    const credentials = { domain: "test.myshopify.com", version: "2026-10", clientId: "test-client-a", clientSecret: "test-secret" };
    let requests = 0;
    const fetcher = async (input, init) => {
        requests++;
        assert.equal(String(input), "https://test.myshopify.com/admin/oauth/access_token");
        assert.equal(init?.method, "POST");
        assert.equal(init?.redirect, "error");
        assert.equal(init?.cache, "no-store");
        const body = new URLSearchParams(String(init?.body));
        assert.equal(body.get("grant_type"), "client_credentials");
        assert.equal(body.get("client_id"), "test-client-a");
        assert.equal(body.get("client_secret"), "test-secret");
        assert.equal(body.has("scope"), false);
        return json({ access_token: "mock-token", expires_in: 86399, scope: "read_orders" });
    };
    assert.equal(await getShopifyToken(credentials, fetcher), "mock-token");
    assert.equal(await getShopifyToken(credentials, fetcher), "mock-token");
    assert.equal(requests, 1);
});
test("Shopify app authentication rejects excess scopes, invalid expiry and failed requests", async () => {
    const credentials = { domain: "test.myshopify.com", version: "2026-10", clientId: "test-client-b", clientSecret: "test-secret" };
    await assert.rejects(getShopifyToken(credentials, async () => json({ access_token: "x", expires_in: 1000, scope: "read_orders,write_orders" })), /read_orders-only/);
    await assert.rejects(getShopifyToken(credentials, async () => json({ access_token: "x", expires_in: 5, scope: "read_orders" })), /expiry/);
    await assert.rejects(getShopifyToken(credentials, async () => json({ error: "secret" }, 403)), error => error instanceof Error && error.message.includes("403") && !error.message.includes("secret"));
});
test("Shopify paginates and separates original paid/refunded order value from net revenue", async () => {
    let calls = 0;
    const fetcher = async (input, init) => {
        calls++;
        assert.equal(String(input), "https://test.myshopify.com/admin/api/2026-10/graphql.json");
        assert.equal(init?.method, "POST");
        assert.equal(init?.cache, "no-store");
        assert.equal(new Headers(init?.headers).get("X-Shopify-Access-Token"), "shop-test");
        const body = JSON.parse(String(init?.body));
        assert.ok(!body.query.includes("customer"));
        assert.ok(!body.query.includes("mutation"));
        assert.equal(body.variables.after, calls === 1 ? null : "cursor-1");
        assert.ok(body.variables.filter.includes("2026-10-14T00:00:00Z"));
        assert.ok(body.variables.filter.includes("created_at:<'2026-11-13T00:00:00.000Z'"));
        return json(shopPayload(calls === 1, calls === 1 ? "cursor-1" : null));
    };
    const result = await fetchShopify(shopConfig, period, fetcher);
    assert.equal(calls, 2);
    assert.equal(result.orders, 4);
    assert.equal(result.grossOrderValue, 1400);
});
test("Shopify fails rather than displaying incomplete or invalid reports", async () => {
    await assert.rejects(fetchShopify(shopConfig, period, async () => json({ errors: [{ message: "private details" }] })), /rejected/);
    await assert.rejects(fetchShopify(shopConfig, period, async () => json(shopPayload(true, "same"))), /repeated/);
    let calls = 0;
    await assert.rejects(fetchShopify(shopConfig, period, async () => json(shopPayload(true, `cursor-${++calls}`))), /2,000/);
    assert.equal(calls, 20);
    const payload = shopPayload();
    payload.data.shop.myshopifyDomain = "wrong.myshopify.com";
    await assert.rejects(fetchShopify(shopConfig, period, async () => json(payload)), /different store/);
});
test("Shopify version fallback is visible instead of silently changing the API contract", async () => {
    await assert.rejects(fetchShopify(shopConfig, period, async () => new Response(JSON.stringify(shopPayload()), {
        headers: { "X-Shopify-API-Version": "2027-01" }
    })), /fell forward/);
});
test("Shopify missing cancellation data cannot silently discard orders", async () => {
    const payload = shopPayload();
    const first = payload.data.orders.nodes[0];
    assert.ok(first);
    const { cancelledAt: _, ...missingCancellation } = first;
    const malformed = {
        data: {
            ...payload.data,
            orders: { ...payload.data.orders, nodes: [missingCancellation] }
        }
    };
    await assert.rejects(fetchShopify(shopConfig, period, async () => json(malformed)), /missing text/);
});
