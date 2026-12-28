import { test } from "node:test";
import assert from "node:assert/strict";
import { checkCreationAccess, creationToken, sendPausedCampaign, validateCreation } from "../../../src/ads/lib/campaign-create.ts";
const request = { account: "3802939053359868", name: "Test", requestId: "7b6e97a7-6aa6-4f8d-81ab-2966072e55dc" };
const config = { token: "fixture", version: "v27.0" };
test("reuse of the reporting token requires explicit opt-in", () => {
    assert.equal(creationToken({ META_ACCESS_TOKEN: "report" }), null);
    assert.equal(creationToken({ META_ACCESS_TOKEN: "report", ADS_CREATION_USE_REPORTING_TOKEN: "true" }), "report");
    assert.equal(creationToken({ META_ACCESS_TOKEN: "report", META_CREATION_ACCESS_TOKEN: "write", ADS_CREATION_USE_REPORTING_TOKEN: "true" }), "write");
});
test("validates allowed accounts, campaign names and idempotency IDs", () => {
    assert.equal(validateCreation({ ...request, name: "  Sale  " }).name, "Sale");
    assert.throws(() => validateCreation({ ...request, account: "325761860503286" }), /restricted/);
    assert.throws(() => validateCreation({ ...request, name: " \n " }), /campaign name/);
    assert.throws(() => validateCreation({ ...request, requestId: "bad" }), /Invalid creation request/);
});
test("checks management scope and matching active account", async () => {
    const fetcher = async (input) => String(input).includes("/me/permissions")
        ? Response.json({ data: [{ permission: "ads_management", status: "granted" }] })
        : Response.json({ id: `act_${request.account}`, account_status: 1 });
    await checkCreationAccess(config, request.account, fetcher);
    await assert.rejects(checkCreationAccess(config, request.account, async (input) => String(input).includes("/me/permissions")
        ? Response.json({ data: [{ permission: "ads_read", status: "granted" }] })
        : Response.json({ id: `act_${request.account}`, account_status: 1 })), /ads_management/);
    await assert.rejects(checkCreationAccess(config, request.account, async (input) => String(input).includes("/me/permissions")
        ? Response.json({ data: [{ permission: "ads_management", status: "granted" }] })
        : Response.json({ id: "act_999", account_status: 1 })), /matching/);
});
test("creates only paused sales shell with idempotency header and no budget or ads", async () => {
    const fetcher = async (input, init) => {
        assert.equal(String(input), `https://graph.facebook.com/v27.0/act_${request.account}/campaigns`);
        assert.equal(init?.method, "POST");
        const headers = new Headers(init?.headers);
        assert.equal(headers.get("x-client-idempotent-key"), request.requestId);
        const body = new URLSearchParams(String(init?.body));
        assert.equal(body.get("status"), "PAUSED");
        assert.equal(body.get("objective"), "OUTCOME_SALES");
        assert.equal(body.get("special_ad_categories"), "[]");
        assert.equal(body.has("daily_budget"), false);
        assert.equal(body.has("adset_id"), false);
        return Response.json({ id: "12345" });
    };
    assert.equal(await sendPausedCampaign(config, request, fetcher), "12345");
    await assert.rejects(sendPausedCampaign(config, request, async () => new Response("", { status: 500 })), /uncertain/);
});
