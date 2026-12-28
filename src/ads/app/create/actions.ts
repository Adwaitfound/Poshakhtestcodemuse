"use server";
import { adsEnvironment } from "@/ads/environment";
import { adsLedgerConfigured,openAdsLedger } from "@/ads/ledger";
import { requireOperator } from "../../lib/auth";
import { checkCreationAccess,creationToken,sendPausedCampaign,validateCreation } from "../../lib/campaign-create";
export type CreateState = {
    status: "idle" | "error" | "created" | "uncertain";
    message: string;
    id?: string;
};
export async function createCampaign(_previous: CreateState, form: FormData): Promise<CreateState> {
    await requireOperator();
    let request: ReturnType<typeof validateCreation>;
    try {
        if (form.get("confirm") !== "yes")
            throw new Error("Confirm the reviewed campaign before creating it.");
        request = validateCreation({ account: String(form.get("account") ?? ""), name: String(form.get("name") ?? ""), requestId: String(form.get("requestId") ?? "") });
        if (adsEnvironment().ADS_CREATION_ENABLED !== "true")
            throw new Error("Creation is disabled. A separate write connection and shared approval ledger must be configured first.");
        const token = creationToken(adsEnvironment());
        if (!token || !adsLedgerConfigured())
            throw new Error("Creation is not configured: a write-capable token and shared approval database are required.");
        const config = { token, version: "v27.0" };
        await checkCreationAccess(config, request.account);
        const db = await openAdsLedger();
        try {
            (await db.assertSchema());
            const inserted = (await db.prepare("INSERT INTO campaign_requests (id,account,name,status,created_at) VALUES ($1,$2,$3,'pending',$4) ON CONFLICT DO NOTHING")
                .run(request.requestId, request.account, request.name, new Date().toISOString()));
            if (inserted.changes !== 1)
                return { status: "uncertain", message: "This request was already submitted. Check Ads Manager and the shared approval ledger before trying again; no duplicate was sent." };
            try {
                const id = await sendPausedCampaign(config, request);
                (await db.prepare("UPDATE campaign_requests SET status='created', campaign_id=$1 WHERE id=$2").run(id, request.requestId));
                return { status: "created", id, message: "Meta returned a campaign ID. The campaign was requested as PAUSED; verify its status in Ads Manager before continuing." };
            }
            catch (issue) {
                console.error("Paused campaign creation outcome uncertain", { type: issue instanceof Error ? issue.name : "Unknown" });
                return { status: "uncertain", message: "The creation result is uncertain. Check Ads Manager and the shared approval ledger before attempting another creation; do not retry blindly." };
            }
        }
        finally {
            (await db.close());
        }
    }
    catch (issue) {
        console.error("Paused campaign creation blocked", { type: issue instanceof Error ? issue.name : "Unknown" });
        return { status: "error", message: issue instanceof Error && !["TypeError", "SyntaxError", "AbortError", "TimeoutError"].includes(issue.name)
                ? issue.message : "Creation could not be verified. No campaign request was sent." };
    }
}
