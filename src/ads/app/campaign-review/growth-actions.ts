"use server";
import { adsEnvironment } from "@/ads/environment";
import { requireOperator } from "../../lib/auth";
import { selectDates } from "../../lib/dates";
import { fetchGrowthOpportunities } from "../../lib/growth-opportunities";
import { metaConfig,resolveMetaPeriod } from "../../lib/meta";
export type GrowthState = {
    status: "idle";
} | {
    status: "error";
    message: string;
} | {
    status: "ready";
    result: Awaited<ReturnType<typeof fetchGrowthOpportunities>>;
};
export async function checkGrowth(_previous: GrowthState, form: FormData): Promise<GrowthState> {
    await requireOperator();
    try {
        const account = form.get("account"), range = form.get("range"), since = form.get("since"), until = form.get("until");
        if (typeof account !== "string" || typeof range !== "string" || (since !== null && typeof since !== "string") ||
            (until !== null && typeof until !== "string"))
            throw new Error("Invalid report selection.");
        const config = metaConfig(adsEnvironment());
        if (!config || !config.ids.includes(account))
            throw new Error("Select a configured account.");
        const selection = selectDates({ range, ...(since ? { since } : {}), ...(until ? { until } : {}) });
        const period = await resolveMetaPeriod(config, account, selection.period);
        return { status: "ready", result: await fetchGrowthOpportunities(config, account, period) };
    }
    catch (issue) {
        console.error("Growth screening failed", { type: issue instanceof Error ? issue.name : "Unknown" });
        return { status: "error", message: issue instanceof Error && !["TypeError", "SyntaxError", "TimeoutError", "AbortError"].includes(issue.name)
                ? issue.message : "Growth screening could not retrieve a complete Meta report. Check the connection and retry later." };
    }
}
