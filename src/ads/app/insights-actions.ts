"use server";
import { adsEnvironment } from "@/ads/environment";
import { requireOperator } from "../lib/auth";
import { fetchCreativeTrendReport,type AccountTrendDay,type CreativeEvidence } from "../lib/creative-trends";
import { selectDates,validCalendarDate } from "../lib/dates";
import { metaConfig } from "../lib/meta";
import type { Period } from "../lib/reporting";
export type InsightsState = {
    status: "idle";
} | {
    status: "error";
    message: string;
} | {
    status: "ready";
    account: string;
    period: Period;
    previous: Period;
    rows: CreativeEvidence[];
    accountName: string;
    currency: string;
    timezone: string;
    accountDays: AccountTrendDay[];
    previousAccountDays: AccountTrendDay[];
    checkedAt: string;
};
export async function loadCreativeEvidence(_previous: InsightsState, form: FormData): Promise<InsightsState> {
    await requireOperator();
    try {
        const config = metaConfig(adsEnvironment());
        if (!config)
            throw new Error("Meta reporting is not configured.");
        const account = form.get("account"), since = form.get("since"), until = form.get("until");
        if (typeof account !== "string" || !config.ids.includes(account) || typeof since !== "string" ||
            typeof until !== "string" || !validCalendarDate(since) || !validCalendarDate(until)) {
            throw new Error("Choose a configured account and valid start/end dates.");
        }
        const selection = selectDates({ range: "custom", since, until });
        if (!selection.period)
            throw new Error("Choose a valid completed reporting period.");
        const report = await fetchCreativeTrendReport(config, account, selection.period);
        return { status: "ready", account, period: selection.period, ...report, checkedAt: new Date().toISOString() };
    }
    catch (issue) {
        console.error("Creative evidence read failed", { type: issue instanceof Error ? issue.name : "Unknown" });
        return { status: "error", message: issue instanceof Error && !["TypeError", "SyntaxError", "TimeoutError", "AbortError"].includes(issue.name)
                ? issue.message : "Creative evidence could not be loaded. Check reporting access and dates, then retry." };
    }
}
