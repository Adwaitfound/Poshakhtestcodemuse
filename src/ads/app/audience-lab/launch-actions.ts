"use server";
import { adsEnvironment } from "@/ads/environment";
import { adsLedgerConfigured,openAdsLedger } from "@/ads/ledger";
import { assertAudienceTestCreationAllowed,createPausedAudienceTest,loadAudienceTestJob,prepareAudienceTestLedger,reconcileAudienceTestObject,refreshAudienceTestCreationReview,reviewAudienceTest,reviewAudienceTestActivation,stopInterruptedAudienceTest,storeAudienceTestReview,type TestActivationReview,type TestLaunchJob } from "../../lib/audience-test-launch";
import { requireOperator } from "../../lib/auth";
import { creationToken } from "../../lib/campaign-create";
import { prepareCompleteLedger } from "../../lib/complete-ledger";
export type AudienceLaunchState = {
    status: "idle" | "ready" | "error";
    message: string;
    job?: TestLaunchJob;
    activation?: TestActivationReview;
};
async function connection() {
    const token = creationToken(adsEnvironment());
    if (!token || !adsLedgerConfigured())
        throw new Error("Configure the separate creation connection and shared approval database before reviewing a launch.");
    const db = await openAdsLedger();
    try {
        (await prepareCompleteLedger(db));
        (await prepareAudienceTestLedger(db));
    }
    catch (issue) {
        (await db.close());
        throw issue;
    }
    return { db, config: { token, version: "v27.0" } };
}
export async function audienceLaunchAction(previous: AudienceLaunchState, form: FormData): Promise<AudienceLaunchState> {
    await requireOperator();
    let resource: Awaited<ReturnType<typeof connection>> | undefined;
    const operation = form.get("operation");
    let id = String(form.get("jobId") ?? "");
    try {
        if (!["prepare", "load", "create", "reconcile", "stop-interrupted", "refresh-review", "review-activation"].includes(String(operation)))
            throw new Error("Unsupported audience-test operation.");
        if (operation === "create")
            assertAudienceTestCreationAllowed(adsEnvironment(), form.get("confirm"));
        if (operation === "reconcile" && form.get("confirmReconcile") !== "yes")
            throw new Error("Confirm the exact existing object ID from Ads Manager. This action never resends it.");
        if (operation === "stop-interrupted" && form.get("confirmInterrupted") !== "yes")
            throw new Error("Confirm stopping an expired local worker record without resending anything.");
        resource = (await connection());
        const { db, config } = resource;
        if (operation === "prepare") {
            const planText = String(form.get("plan") ?? "");
            if (planText.length > 100000)
                throw new Error("Test plan is too large.");
            const review = await reviewAudienceTest(config, {
                plan: JSON.parse(planText), campaign: String(form.get("campaign") ?? ""),
                start: `${String(form.get("start") ?? "")}:00+05:30`, end: `${String(form.get("end") ?? "")}:00+05:30`,
                pixel: String(form.get("pixel") ?? ""), creativeIds: ["creative1", "creative2", "creative3"].map(key => String(form.get(key) ?? "").trim())
            });
            (await storeAudienceTestReview(db, review));
            id = review.id;
            return { status: "ready", job: (await loadAudienceTestJob(db, id)), message: "Exact launch review saved to the shared approval ledger. All Meta calls were read-only. Inspect every asset and cell before approving PAUSED creation." };
        }
        if (operation === "load")
            return { status: "ready", job: (await loadAudienceTestJob(db, id)), message: "Stored test ledger loaded; this is not a fresh Meta delivery check." };
        if (operation === "stop-interrupted")
            return { status: "ready", job: (await stopInterruptedAudienceTest(db, id)),
                message: "Expired local worker stopped. No Meta writes were sent. Inspect every stored request and reconcile unknown IDs before continuing." };
        if (operation === "refresh-review")
            return { status: "ready", job: await refreshAudienceTestCreationReview(db, config, id),
                message: "Unchanged assets, targeting, dates and known PAUSED objects reverified. A new creation approval fingerprint replaces the old one; the original plan/audit were preserved. No Meta writes sent." };
        if (operation === "create")
            return { status: "ready",
                job: await createPausedAudienceTest(db, config, id, String(form.get("hash") ?? "")),
                message: "The complete batch and exact inventory were verified PAUSED. No activation was sent. Save its review ID for recovery and results." };
        if (operation === "reconcile")
            return { status: "ready",
                job: await reconcileAudienceTestObject(db, config, id, String(form.get("stepKey") ?? ""), String(form.get("objectId") ?? "").trim()),
                message: "Existing object verified PAUSED and attached to its recorded request. Nothing was resent. Review the ledger before continuing." };
        const activation = await reviewAudienceTestActivation(db, config, id);
        return { status: "ready", job: (await loadAudienceTestJob(db, id)), activation,
            message: "Fresh inventory, assets, schedule and total budget checked. Review only: nothing was activated. Any spending requires new exact-scope approval outside this lab." };
    }
    catch (issue) {
        console.error("Audience-test launch stopped", { operation, type: issue instanceof Error ? issue.name : "Unknown" });
        let job = previous.job;
        if (resource && id) {
            try {
                job = (await loadAudienceTestJob(resource.db, id));
            }
            catch (ledgerIssue) {
                console.error("Audience-test ledger refresh failed", { type: ledgerIssue instanceof Error ? ledgerIssue.name : "Unknown" });
                return { status: "error", message: "The request and ledger refresh failed. Inspect the persistent ledger and Ads Manager; do not recreate or resend this batch." };
            }
        }
        return { status: "error", job, message: issue instanceof Error &&
                !["TypeError", "SyntaxError", "TimeoutError", "AbortError"].includes(issue.name) ? issue.message
                : "The test request could not be verified. Inspect the ledger and Ads Manager; uncertain writes must not be retried." };
    }
    finally {
        (await resource?.db.close());
    }
}
