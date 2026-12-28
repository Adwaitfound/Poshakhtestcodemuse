"use server";
import { adsEnvironment } from "@/ads/environment";
import { adsLedgerConfigured,openAdsLedger } from "@/ads/ledger";
import { requireOperator } from "../../lib/auth";
import { checkCreationAccess,creationToken } from "../../lib/campaign-create";
import { fetchPauseSnapshot,sendPause,validatePauseTarget,verifyPauseReview } from "../../lib/campaign-pause";
import { preparePauseLedger,recordPauseRequest,recordVerifiedPause } from "../../lib/pause-ledger";
export type PauseState = {
    status: "idle" | "error" | "paused" | "uncertain";
    message: string;
};
export async function pauseCampaign(_previous: PauseState, form: FormData): Promise<PauseState> {
    await requireOperator();
    let sent = false;
    try {
        if (form.get("confirm") !== "yes")
            throw new Error("Confirm the specific campaign pause before submitting.");
        const account = String(form.get("account") ?? ""), id = String(form.get("id") ?? "");
        const name = String(form.get("name") ?? ""), requestId = String(form.get("requestId") ?? "");
        validatePauseTarget(account, id);
        if (!/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(requestId))
            throw new Error("Invalid request ID. Refresh and review again.");
        if (adsEnvironment().ADS_CAMPAIGN_PAUSE_ENABLED !== "true")
            throw new Error("Campaign pausing is disabled. Configure the local pause control before using it.");
        const token = creationToken(adsEnvironment());
        if (!token || !adsLedgerConfigured())
            throw new Error("A write-capable connection and shared approval database are required.");
        const config = { token, version: "v27.0" };
        await checkCreationAccess(config, account);
        const snapshot = await fetchPauseSnapshot(config, account, id);
        verifyPauseReview(snapshot, name);
        const db = await openAdsLedger();
        try {
            (await preparePauseLedger(db));
            if (!(await recordPauseRequest(db, { id: requestId, account, campaignId: id, name }, new Date().toISOString()))) {
                return { status: "uncertain", message: "This request or campaign has an unresolved pause submission. Check Meta and the shared approval ledger; no update was sent." };
            }
            try {
                sent = true;
                await sendPause(config, snapshot);
                const after = await fetchPauseSnapshot(config, account, id);
                if (after.status !== "PAUSED")
                    throw new Error("Meta did not confirm paused status.");
                (await recordVerifiedPause(db, requestId));
                return { status: "paused", message: "Meta confirmed the campaign's configured status is PAUSED. Check Ads Manager for final delivery status." };
            }
            catch (issue) {
                console.error("Campaign pause outcome uncertain", { type: issue instanceof Error ? issue.name : "Unknown" });
                return { status: "uncertain", message: "The pause outcome is uncertain. Check Ads Manager and the shared approval ledger; do not retry blindly." };
            }
        }
        finally {
            (await db.close());
        }
    }
    catch (issue) {
        console.error("Campaign pause blocked", { type: issue instanceof Error ? issue.name : "Unknown" });
        if (sent)
            return { status: "uncertain", message: "The pause outcome is uncertain. Check Ads Manager and the shared approval ledger; do not retry blindly." };
        return { status: "error", message: issue instanceof Error && !["TypeError", "SyntaxError", "AbortError", "TimeoutError"].includes(issue.name)
                ? issue.message : "The pause could not be verified. No update was sent." };
    }
}
