"use server";
import { adsEnvironment } from "@/ads/environment";
import { suggestAccount,type AccountSuggestion } from "../../lib/account-suggestion";
import { requireOperator } from "../../lib/auth";
import { creationAccounts } from "../../lib/campaign-create";
import { suggestCreative,type CreativeSuggestion } from "../../lib/creative-suggestion";
import { fetchExplorer } from "../../lib/explorer";
import { fetchMetaAccount,metaConfig } from "../../lib/meta";
import { reportingPeriod } from "../../lib/reporting";
export type SuggestionState = {
    status: "idle";
} | {
    status: "error";
    message: string;
} | {
    status: "ready";
    suggestion: AccountSuggestion;
};
export type CreativeSuggestionState = {
    status: "idle";
} | {
    status: "error";
    message: string;
} | {
    status: "ready";
    suggestion: CreativeSuggestion;
};
export async function compareCreatives(_previous: CreativeSuggestionState, form: FormData): Promise<CreativeSuggestionState> {
    await requireOperator();
    try {
        const account = String(form.get("account") ?? "");
        if (!creationAccounts.some(id => id === account))
            throw new Error("Choose an approved account.");
        const config = metaConfig(adsEnvironment());
        if (!config || !config.ids.includes(account))
            throw new Error("The selected account is not configured for reporting.");
        const period = reportingPeriod();
        return { status: "ready", suggestion: suggestCreative(await fetchExplorer(config, account, period), period) };
    }
    catch (issue) {
        console.error("Creative screening failed", { type: issue instanceof Error ? issue.name : "Unknown" });
        return { status: "error", message: issue instanceof Error && !["TypeError", "SyntaxError", "AbortError", "TimeoutError"].includes(issue.name)
                ? issue.message : "Creative screening failed. Check reporting access and retry." };
    }
}
export async function compareAccounts(): Promise<SuggestionState> {
    await requireOperator();
    try {
        const config = metaConfig(adsEnvironment());
        if (!config || creationAccounts.some(id => !config.ids.includes(id)))
            throw new Error("Both approved accounts must be configured for reporting.");
        const period = reportingPeriod();
        const accounts = await Promise.all(creationAccounts.map(id => fetchMetaAccount(config, id, period)));
        return { status: "ready", suggestion: suggestAccount(accounts, period, creationAccounts) };
    }
    catch (issue) {
        console.error("Campaign account suggestion failed", { type: issue instanceof Error ? issue.name : "Unknown" });
        return { status: "error", message: issue instanceof Error && !["TypeError", "SyntaxError", "AbortError", "TimeoutError"].includes(issue.name)
                ? issue.message : "The account comparison failed. Check reporting connections and retry." };
    }
}
