"use server";
import { adsEnvironment } from "@/ads/environment";
import { adsLedgerConfigured,openAdsLedger } from "@/ads/ledger";
import { requireOperator } from "../../lib/auth";
import { prepareBudgetLedger,recordBudgetRequest,recordVerifiedBudget } from "../../lib/budget-ledger";
import { fetchBudgetSnapshot,rupeesToPaise,sendBudget,verifyBudgetReview,type BudgetSnapshot } from "../../lib/campaign-budget";
import { checkCreationAccess,creationToken } from "../../lib/campaign-create";
import { validatePauseTarget } from "../../lib/campaign-pause";
export type BudgetState = {
    status: "idle" | "error" | "verified" | "uncertain";
    message: string;
};
export async function updateCampaignBudget(_previous: BudgetState, form: FormData): Promise<BudgetState> {
    await requireOperator();
    let sent = false;
    try {
        if (form.get("confirm") !== "yes")
            throw new Error("Confirm the exact budget change.");
        const reviewed: BudgetSnapshot = { account: String(form.get("account") ?? ""), id: String(form.get("id") ?? ""),
            name: String(form.get("name") ?? ""), status: String(form.get("status") ?? ""), dailyBudget: String(form.get("oldBudget") ?? "") };
        validatePauseTarget(reviewed.account, reviewed.id);
        const next = rupeesToPaise(String(form.get("newBudget") ?? "")), requestId = String(form.get("requestId") ?? "");
        if (!/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(requestId))
            throw new Error("Invalid request ID; refresh and review again.");
        if (adsEnvironment().ADS_CAMPAIGN_BUDGET_ENABLED !== "true")
            throw new Error("Campaign budget editing is disabled.");
        const token = creationToken(adsEnvironment());
        if (!token || !adsLedgerConfigured())
            throw new Error("A write connection and shared approval database are required.");
        const config = { token, version: "v27.0" };
        await checkCreationAccess(config, reviewed.account);
        const current = await fetchBudgetSnapshot(config, reviewed.account, reviewed.id);
        verifyBudgetReview(current, reviewed, next);
        const db = await openAdsLedger();
        try {
            (await prepareBudgetLedger(db));
            if (!(await recordBudgetRequest(db, requestId, current, next, new Date().toISOString()))) {
                return { status: "uncertain", message: "A request is already recorded or this campaign has an unresolved budget update. Check Meta and the shared approval ledger; no update was sent." };
            }
            sent = true;
            await sendBudget(config, current, next);
            const after = await fetchBudgetSnapshot(config, current.account, current.id);
            if (after.dailyBudget !== next)
                throw new Error("Meta did not confirm the requested budget.");
            (await recordVerifiedBudget(db, requestId));
            return { status: "verified", message: "Meta confirmed the new campaign daily budget. Check delivery and spending in Ads Manager." };
        }
        finally {
            (await db.close());
        }
    }
    catch (issue) {
        console.error("Campaign budget update failed", { type: issue instanceof Error ? issue.name : "Unknown" });
        if (sent)
            return { status: "uncertain", message: "The budget update outcome is uncertain. Check Ads Manager and the shared approval ledger; do not retry blindly." };
        return { status: "error", message: issue instanceof Error && !["TypeError", "SyntaxError", "AbortError", "TimeoutError"].includes(issue.name)
                ? issue.message : "The budget update could not be verified. No update was sent." };
    }
}
