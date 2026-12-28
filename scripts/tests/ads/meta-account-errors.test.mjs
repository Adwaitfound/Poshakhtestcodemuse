import { test } from "node:test";
import assert from "node:assert/strict";
import { fetchMetaAccount } from "../../../src/ads/lib/meta.ts";
const config = { token: "fixture-token", version: "v27.0", ids: ["12345678"] };
const period = { since: "2026-10-01", until: "2026-10-30" };
test("account errors identify the endpoint and rate limit without exposing provider messages", async () => {
    await assert.rejects(fetchMetaAccount(config, "12345678", period, async (input) => {
        if (String(input).includes("/insights?"))
            return Response.json({ data: [] });
        return Response.json({ error: { code: 80004, error_subcode: 2446079, message: "secret fixture-token" } }, { status: 400 });
    }), issue => {
        assert.ok(issue instanceof Error);
        assert.match(issue.message, /ending 5678.*account details.*HTTP 400.*80004 \/ 2446079.*rate limiting/);
        assert.doesNotMatch(issue.message, /secret|fixture-token/);
        return true;
    });
});
test("insights errors identify the failed endpoint and unknown codes do not claim rate limiting", async () => {
    await assert.rejects(fetchMetaAccount(config, "12345678", period, async (input) => {
        if (String(input).includes("/insights?"))
            return Response.json({ error: { code: 99999 } }, { status: 400 });
        return Response.json({ id: "act_12345678", name: "Test", currency: "INR", timezone_name: "Asia/Kolkata", account_status: 1 });
    }), issue => {
        assert.ok(issue instanceof Error);
        assert.match(issue.message, /ending 5678.*Insights.*code 99999.*reporting access/);
        assert.doesNotMatch(issue.message, /rate limiting/);
        return true;
    });
});
test("rejected token errors give private connection recovery rather than rate-limit guidance", async () => {
    await assert.rejects(fetchMetaAccount(config, "12345678", period, async (input) => {
        if (String(input).includes("/insights?"))
            return Response.json({ error: { code: 190, message: "secret fixture-token" } }, { status: 400 });
        return Response.json({ id: "act_12345678", name: "Test", currency: "INR", timezone_name: "Asia/Kolkata", account_status: 1 });
    }), issue => {
        assert.ok(issue instanceof Error);
        assert.match(issue.message, /ending 5678.*Insights.*code 190.*access token.*privately.*restart/);
        assert.doesNotMatch(issue.message, /rate limiting|secret|fixture-token/);
        return true;
    });
});
test("missing error body is surfaced without inventing a code", async () => {
    await assert.rejects(fetchMetaAccount(config, "12345678", period, async (input) => {
        if (String(input).includes("/insights?"))
            return Response.json({ data: [] });
        return new Response("{}", { status: 503 });
    }), /ending 5678.*account details.*HTTP 503.*reporting access/);
});
