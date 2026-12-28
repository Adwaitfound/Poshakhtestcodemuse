import { test } from "node:test";
import assert from "node:assert/strict";
import { fetchRetargetingAudiences, parseRetargetingAudiences, simpleWebsiteRule } from "../../../src/ads/lib/retargeting-audiences.ts";
const row = { id: "123", name: "Website", subtype: "WEBSITE", pixel_id: "456",
    delivery_status: { code: 200 }, operation_status: { code: 471 },
    approximate_count_lower_bound: 100, approximate_count_upper_bound: 200 };
test("parses audience codes and size without treating unknown as ready", () => {
    const [audience, unknown] = parseRetargetingAudiences([row, { id: "124", name: "Unknown", approximate_count_lower_bound: -1 }]);
    assert.deepEqual(audience, { id: "123", name: "Website", subtype: "WEBSITE", pixelId: "456",
        deliveryCode: 200, operationCode: 471, lower: 100, upper: 200, simpleRule: null });
    assert.equal(unknown?.lower, null);
    assert.equal(unknown?.deliveryCode, null);
    assert.equal(unknown?.subtype, "Unavailable");
});
test("recognizes only an exact single-event inclusion without additional restrictions", () => {
    const rule = { inclusions: { operator: "or", rules: [{
                    event_sources: [{ type: "pixel", id: "456" }], retention_seconds: 30 * 86400,
                    filter: { operator: "and", filters: [{ field: "event", operator: "eq", value: "AddToCart" }] }
                }] } };
    assert.deepEqual(simpleWebsiteRule(JSON.stringify(rule)), { event: "AddToCart", pixelId: "456", days: 30 });
    assert.deepEqual(simpleWebsiteRule(JSON.stringify({ inclusions: { ...rule.inclusions, rules: [
                { ...rule.inclusions.rules[0], event_sources: [{ type: "pixel", id: 456 }] }
            ] } })), { event: "AddToCart", pixelId: "456", days: 30 });
    assert.equal(simpleWebsiteRule(JSON.stringify({ inclusions: { ...rule.inclusions, rules: [
                { ...rule.inclusions.rules[0], event_sources: [{ type: "pixel", id: Number.MAX_SAFE_INTEGER + 1 }] }
            ] } })), null);
    assert.equal(simpleWebsiteRule(JSON.stringify({ ...rule, exclusions: {} })), null);
    assert.equal(simpleWebsiteRule(JSON.stringify({ inclusions: { ...rule.inclusions, rules: [
                { ...rule.inclusions.rules[0], filter: { operator: "and", filters: [
                            { field: "event", operator: "eq", value: "AddToCart" }, { field: "url", operator: "contains", value: "product" }
                        ] } }
            ] } })), null);
    assert.equal(simpleWebsiteRule("{"), null);
    assert.equal(simpleWebsiteRule(JSON.stringify({ inclusions: { ...rule.inclusions, rules: [
                { ...rule.inclusions.rules[0], retention_seconds: 1 }
            ] } })), null);
});
test("rejects malformed, duplicate or inconsistent audience data", () => {
    assert.throws(() => parseRetargetingAudiences([row, row]), /duplicate/);
    assert.throws(() => parseRetargetingAudiences([{ ...row, pixel_id: "invalid" }]), /pixel/);
    assert.throws(() => parseRetargetingAudiences([{ ...row, delivery_status: { code: "200" } }]), /status/);
    assert.throws(() => parseRetargetingAudiences([{ ...row, approximate_count_lower_bound: 300 }]), /inconsistent/);
});
test("uses read-only allowlisted paginated account endpoint and fails on provider errors", async () => {
    const account = "1556543769812764", paths = [];
    const fetcher = async (input, init) => {
        const url = new URL(String(input));
        paths.push(url.pathname);
        assert.equal(init?.method, undefined);
        assert.equal(init?.redirect, "error");
        assert.ok(!url.href.includes("fixture"));
        if (!url.searchParams.has("after"))
            return Response.json({ data: [row],
                paging: { next: "https://untrusted.invalid", cursors: { after: "next" } } });
        return Response.json({ data: [{ ...row, id: "124" }] });
    };
    assert.equal((await fetchRetargetingAudiences({ token: "fixture", version: "v27.0" }, account, fetcher)).length, 2);
    assert.deepEqual(paths, [`/v27.0/act_${account}/customaudiences`, `/v27.0/act_${account}/customaudiences`]);
    await assert.rejects(fetchRetargetingAudiences({ token: "fixture", version: "v27.0" }, "1", fetcher), /approved/);
    await assert.rejects(fetchRetargetingAudiences({ token: "fixture", version: "v27.0" }, account, async () => new Response("", { status: 403 })), /HTTP 403/);
});
