"use server";
import { adsEnvironment } from "@/ads/environment";
import { requireOperator } from "../../lib/auth";
import { metaConfig } from "../../lib/meta";
import { fetchGrowthEvidence,type GrowthEvidence } from "../../lib/test-scale";
export async function loadGrowthEvidence(account: string): Promise<{
    status: "ready";
    data: GrowthEvidence;
} | {
    status: "error";
    message: string;
}> {
    await requireOperator();
    try {
        const config = metaConfig(adsEnvironment());
        if (!config)
            throw new Error("Meta reporting is not configured.");
        return { status: "ready", data: await fetchGrowthEvidence(config, account) };
    }
    catch (issue) {
        console.error("Test and scale evidence failed", { type: issue instanceof Error ? issue.name : "Unknown" });
        return { status: "error", message: issue instanceof Error &&
                !["TypeError", "SyntaxError", "TimeoutError", "AbortError"].includes(issue.name) ? issue.message :
                "Existing performance could not be verified. No partial growth recommendations or Meta changes were made." };
    }
}
