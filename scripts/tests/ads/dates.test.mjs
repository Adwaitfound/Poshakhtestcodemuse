import { test } from "node:test";
import assert from "node:assert/strict";
import { dateHref, selectDates, shopifyPeriodAvailable } from "../../../src/ads/lib/dates.ts";
import { resolveMetaPeriod } from "../../../src/ads/lib/meta.ts";
import { previousPeriod } from "../../../src/ads/lib/scenarios.ts";
const now = new Date("2024-03-01T12:00:00Z");
const config = { token: "fixture", version: "v20.0", ids: ["1", "2", "3"] };
test("presets use inclusive UTC dates including leap day and year transitions", () => {
    assert.deepEqual(selectDates({ range: "today" }, now).period, { since: "2024-03-01", until: "2024-03-01" });
    assert.deepEqual(selectDates({ range: "yesterday" }, now).period, { since: "2024-02-29", until: "2024-02-29" });
    assert.deepEqual(selectDates({ range: "7d" }, now).period, { since: "2024-02-23", until: "2024-02-29" });
    assert.deepEqual(selectDates({}, now).period, { since: "2024-01-31", until: "2024-02-29" });
    assert.deepEqual(selectDates({ range: "90d" }, new Date("2026-01-01T00:00:00Z")).period, { since: "2025-10-03", until: "2025-12-31" });
    assert.equal(selectDates({ range: "lifetime" }, now).period, null);
});
test("custom dates reject invalid, reversed, missing and future values", () => {
    for (const params of [
        { range: "bad" }, { range: "custom" }, { range: "custom", since: "2024-02-30", until: "2024-03-01" },
        { range: "custom", since: "2024-03-01", until: "2024-02-29" },
        { range: "custom", since: "2024-02-29", until: "2024-03-02" }
    ])
        assert.throws(() => selectDates(params, now));
    assert.deepEqual(selectDates({ range: "custom", since: "2024-02-29", until: "2024-03-01" }, now).period, { since: "2024-02-29", until: "2024-03-01" });
});
test("Shopify cutoff does not include the partially accessible sixtieth prior day", () => {
    assert.equal(shopifyPeriodAvailable({ since: "2024-01-02", until: "2024-03-01" }, now), true);
    assert.equal(shopifyPeriodAvailable({ since: "2024-01-01", until: "2024-03-01" }, now), false);
});
test("lifetime resolves account-specific dates and rejects provider failures", async () => {
    const fetcher = async (input) => {
        const id = String(input).includes("act_1") ? "1" : "2";
        return Response.json({ id: `act_${id}`, created_time: id === "1" ? "2023-01-15T12:00:00+0000" : "2024-01-01T00:00:00+0000" });
    };
    assert.deepEqual(await resolveMetaPeriod(config, "1", null, now, fetcher), { since: "2023-01-15", until: "2024-02-29" });
    assert.deepEqual(await resolveMetaPeriod(config, "2", null, now, fetcher), { since: "2024-01-01", until: "2024-02-29" });
    await assert.rejects(resolveMetaPeriod(config, "9", null, now, fetcher), /allowlist/);
    await assert.rejects(resolveMetaPeriod(config, "1", null, now, async () => Response.json({ id: "act_2", created_time: "2023-01-15" })), /different account/);
    await assert.rejects(resolveMetaPeriod(config, "1", null, now, async () => Response.json({ id: "act_1", created_time: "2023-02-30" })), /invalid account creation/);
    await assert.rejects(resolveMetaPeriod(config, "1", null, now, async () => new Response("", { status: 500 })), /Meta account/);
});
test("links preserve custom dates and context; previous period is equal length", () => {
    const selection = selectDates({ range: "custom", since: "2024-02-28", until: "2024-03-01" }, now);
    const url = new URL(dateHref("/explorer", selection, { account: "1", campaign: "23" }), "https://example.test");
    assert.equal(url.searchParams.get("campaign"), "23");
    assert.equal(url.searchParams.get("range"), "custom");
    assert.equal(url.searchParams.get("since"), "2024-02-28");
    assert.equal(url.searchParams.get("until"), "2024-03-01");
    assert.deepEqual(previousPeriod(selection.period), { since: "2024-02-25", until: "2024-02-27" });
    assert.deepEqual(previousPeriod({ since: "2024-01-01", until: "2024-01-01" }), { since: "2023-12-31", until: "2023-12-31" });
});
