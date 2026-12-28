import { test } from "node:test";
import assert from "node:assert/strict";
import { buildAutomaticPlan } from "../../../src/ads/lib/automatic-plan.ts";
const period = { since: "2026-10-01", until: "2026-10-30" };
const accounts = { period, accounts: [], candidateId: "2", reason: "Screened" };
const creative = { period, account: "2", candidate: null };
const catalog = { storefrontCount: 2, availableCount: 2, catalogs: [
        { id: "1", name: "Full", itemCount: 2, matchingProducts: 2, inStockProducts: 2, unmatchedProducts: [], unknownErrorItems: 2 },
        { id: "2", name: "Partial", itemCount: 2, matchingProducts: 2, inStockProducts: 1, unmatchedProducts: [], unknownErrorItems: 0 }
    ] };
const ready = (value) => ({ status: "ready", value });
const sets = async (id) => ready({ catalog: { id, name: "Full" }, availableCount: 2, totalSets: 0, excludedSets: 0, sets: [] });
test("automatic plan screens the chosen account and identifies full link and stock matches", async () => {
    const calls = [];
    const plan = await buildAutomaticPlan({
        accounts: async () => ready(accounts),
        catalog: async () => ready(catalog),
        creative: async (id) => { calls.push(id); return ready(creative); },
        productSets: sets
    });
    assert.deepEqual(calls, ["2"]);
    assert.equal(plan.creative.status, "ready");
    assert.deepEqual(plan.fullMatchCatalogs.map(item => item.id), ["1"]);
    assert.deepEqual(plan.productSets.map(item => item.catalogId), ["1"]);
});
test("account failure blocks creative screening without hiding catalog results", async () => {
    let called = false;
    const plan = await buildAutomaticPlan({
        accounts: async () => ({ status: "error", message: "rate limited" }),
        catalog: async () => ready(catalog),
        creative: async () => { called = true; return ready(creative); },
        productSets: sets
    });
    assert.equal(called, false);
    assert.deepEqual(plan.accounts, { status: "error", message: "rate limited" });
    assert.equal(plan.creative.status, "blocked");
    assert.equal(plan.fullMatchCatalogs.length, 1);
});
test("no candidate or no available products never produces a misleading selection", async () => {
    const plan = await buildAutomaticPlan({
        accounts: async () => ready({ ...accounts, candidateId: null }),
        catalog: async () => ready({ ...catalog, availableCount: 0 }),
        creative: async () => { throw new Error("Must not be called"); },
        productSets: async () => { throw new Error("Must not be called"); }
    });
    assert.equal(plan.creative.status, "blocked");
    assert.deepEqual(plan.fullMatchCatalogs, []);
});
test("creative and catalog errors remain visible independently", async () => {
    const plan = await buildAutomaticPlan({
        accounts: async () => ready(accounts),
        catalog: async () => ({ status: "error", message: "catalog unavailable" }),
        creative: async () => ({ status: "error", message: "creative unavailable" }),
        productSets: sets
    });
    assert.deepEqual(plan.catalog, { status: "error", message: "catalog unavailable" });
    assert.deepEqual(plan.creative, { status: "error", message: "creative unavailable" });
    assert.deepEqual(plan.fullMatchCatalogs, []);
});
