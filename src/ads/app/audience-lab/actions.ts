"use server";
import { adsEnvironment } from "@/ads/environment";
import { buildAudienceTest,readLabPlan,type CellResult,type Interest,type TargetingType } from "../../lib/audience-lab";
import { fetchTestResults,searchTestInterests } from "../../lib/audience-lab-meta";
import { requireOperator } from "../../lib/auth";
import { loadStorefront } from "../../lib/catalog-check";
import { metaConfig } from "../../lib/meta";
import type { Period } from "../../lib/reporting";
import type { StorefrontProduct } from "../../lib/storefront-products";
type Result<T> = {
    status: "ready";
    data: T;
} | {
    status: "error";
    message: string;
};
export async function loadAudienceProducts(): Promise<Result<StorefrontProduct[]>> {
    await requireOperator();
    try {
        return { status: "ready", data: await loadStorefront() };
    }
    catch (issue) {
        return failure(issue);
    }
}
function failure(issue: unknown) {
    console.error("Audience lab read failed", { type: issue instanceof Error ? issue.name : "Unknown" });
    return { status: "error" as const, message: issue instanceof Error &&
            !["TypeError", "SyntaxError", "TimeoutError", "AbortError"].includes(issue.name) ? issue.message
            : "Meta evidence could not be retrieved. No ads were changed; check the connection before retrying." };
}
export async function searchInterests(account: string, query: string, type: TargetingType = "interests"): Promise<Result<Interest[]>> {
    await requireOperator();
    try {
        const config = metaConfig(adsEnvironment());
        if (!config)
            throw new Error("Meta reporting is not configured.");
        return { status: "ready", data: await searchTestInterests(config, account, query, fetch, type) };
    }
    catch (issue) {
        return failure(issue);
    }
}
export async function loadTestResults(input: unknown, mappings: unknown, period: Period): Promise<Result<CellResult[]>> {
    await requireOperator();
    try {
        const plan = readLabPlan(input), test = buildAudienceTest(plan);
        if (!mappings || typeof mappings !== "object" || Array.isArray(mappings))
            throw new Error("Invalid ad-set mappings.");
        const entries = Object.entries(mappings);
        if (entries.length > 10 || entries.some(([key, value]) => !test.cells.some(cell => cell.key === key) || typeof value !== "string")) {
            throw new Error("Ad-set mappings do not match this test plan.");
        }
        const cells = entries.flatMap(([key, value]) => typeof value === "string" && value.trim() ? [{ key, id: value.trim() }] : []);
        const config = metaConfig(adsEnvironment());
        if (!config)
            throw new Error("Meta reporting is not configured.");
        return { status: "ready", data: await fetchTestResults(config, plan.account, cells, period) };
    }
    catch (issue) {
        return failure(issue);
    }
}
