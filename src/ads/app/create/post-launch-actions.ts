"use server";
import { adsEnvironment } from "@/ads/environment";
import { adsLedgerConfigured,openAdsLedger } from "@/ads/ledger";
import { requireOperator } from "../../lib/auth";
import { creationToken } from "../../lib/campaign-create";
import { prepareCompleteLedger } from "../../lib/complete-ledger";
import { activateExpansion,createExpansion,loadExpansion,prepareExpansion,prepareExpansionLedger,reviewExpansionActivation,type Expansion } from "../../lib/post-expansion";
import { activateEditedAgeLaunch,activatePostLaunch,createCorrectedCampaign,createPostLaunch,loadPostJob,preparePostLedger,reviewCorrectedCampaign,reviewEditedAgeLaunch,reviewPostActivation,reviewPostLaunch,storePostReview,type LaunchJob } from "../../lib/post-launch";
export type PostLaunchState = {
    status: "idle" | "ready" | "error";
    message: string;
    job?: LaunchJob;
    activation?: Awaited<ReturnType<typeof reviewPostActivation>>;
    correction?: Awaited<ReturnType<typeof reviewCorrectedCampaign>>;
    editedActivation?: Awaited<ReturnType<typeof reviewEditedAgeLaunch>>;
};
async function connection() {
    const token = creationToken(adsEnvironment());
    if (!token || !adsLedgerConfigured())
        throw new Error("A creation connection and shared approval database are required.");
    const db = await openAdsLedger();
    try {
        (await prepareCompleteLedger(db));
        (await preparePostLedger(db));
        (await prepareExpansionLedger(db));
    }
    catch (issue) {
        (await db.close());
        throw issue;
    }
    return { db, config: { token, version: "v27.0" } };
}
export type ExpansionState = {
    status: "idle" | "ready" | "error";
    message: string;
    expansion?: Expansion;
    activation?: Awaited<ReturnType<typeof reviewExpansionActivation>>;
};
export async function expansionAction(previous: ExpansionState, form: FormData): Promise<ExpansionState> {
    await requireOperator();
    let resource: Awaited<ReturnType<typeof connection>> | undefined;
    let id = String(form.get("expansionId") ?? "");
    const operation = form.get("operation");
    try {
        resource = (await connection());
        const { db, config } = resource;
        if (operation === "prepare") {
            const expansion = await prepareExpansion(db, config, String(form.get("parentId") ?? ""), ["firstAd", "secondAd"].map(key => ({ account: "3802939053359868", ad: String(form.get(key) ?? "") })));
            return { status: "ready", expansion, message: "Shared two-ad review saved. No Meta writes. Inspect both base posts and destinations; historical variants and learning are not copied." };
        }
        if (operation === "load-parent") {
            const row = (await db.prepare("SELECT id FROM post_expansions WHERE parent=$1").get(String(form.get("parentId") ?? "")));
            if (typeof row?.id !== "string")
                throw new Error("No expansion exists for this launch yet.");
            id = row.id;
        }
        if (operation === "load" || operation === "load-parent")
            return { status: "ready", expansion: (await loadExpansion(db, id)), message: "Loaded persistent expansion ledger. This is not a fresh delivery check." };
        if (operation === "create") {
            if (form.get("confirm") !== "yes")
                throw new Error("Approve both exact paused additions first.");
            if (adsEnvironment().ADS_COMPLETE_CREATION_ENABLED !== "true")
                throw new Error("Paused creation is disabled; no Meta writes sent.");
            return { status: "ready", expansion: await createExpansion(db, config, id),
                message: "Both additions verified PAUSED in the existing ad set. Original ad, targeting, schedule and shared budget were not updated." };
        }
        if (operation === "review-activation") {
            const activation = await reviewExpansionActivation(db, config, id);
            return { status: "ready", expansion: (await loadExpansion(db, id)), activation,
                message: "Fresh three-ad inventory and unchanged parent settings verified. Separate spending approval expires in ten minutes." };
        }
        if (operation === "activate") {
            if (form.get("confirmSpend") !== "yes")
                throw new Error("Approve activating both additions and potential spending first.");
            if (adsEnvironment().ADS_ACTIVATION_ENABLED !== "true")
                throw new Error("Activation is disabled; no status writes sent.");
            return { status: "ready", expansion: await activateExpansion(db, config, id, String(form.get("hash") ?? "")),
                message: "Both additions verified configured ACTIVE. The existing shared budget and schedule still apply. Delivery and sales are not guaranteed." };
        }
        throw new Error("Unsupported expansion operation.");
    }
    catch (issue) {
        console.error("Existing-post expansion stopped", { operation, type: issue instanceof Error ? issue.name : "Unknown" });
        let expansion = previous.expansion;
        if (resource && id) {
            try {
                expansion = (await loadExpansion(resource.db, id));
            }
            catch (ledgerIssue) {
                console.error("Expansion ledger refresh failed", { type: ledgerIssue instanceof Error ? ledgerIssue.name : "Unknown" });
                return { status: "error", message: "Expansion and ledger refresh failed. Inspect the persistent ledger and Ads Manager before retrying." };
            }
        }
        return { status: "error", expansion, message: issue instanceof Error &&
                !["TypeError", "SyntaxError", "TimeoutError", "AbortError"].includes(issue.name) ? issue.message
                : "Expansion could not be verified. Inspect ledger and Ads Manager; uncertain writes must not be retried." };
    }
    finally {
        (await resource?.db.close());
    }
}
export async function postLaunchAction(previous: PostLaunchState, form: FormData): Promise<PostLaunchState> {
    await requireOperator();
    const operation = form.get("operation");
    let resource: Awaited<ReturnType<typeof connection>> | undefined;
    let id = String(form.get("jobId") ?? "");
    try {
        resource = (await connection());
        const { db, config } = resource;
        if (operation === "prepare") {
            const review = await reviewPostLaunch(config, String(form.get("sourceAccount") ?? ""), String(form.get("sourceAd") ?? ""), String(form.get("budget") ?? ""));
            (await storePostReview(db, review));
            id = review.id;
            return { status: "ready", job: (await loadPostJob(db, id)), message: "Local review saved. No Meta objects were created. Review the existing Page post, schedule and spending settings." };
        }
        if (operation === "refresh")
            return { status: "ready", job: (await loadPostJob(db, id)), message: "Loaded persistent ledger status. This is not a fresh Meta delivery check." };
        if (operation === "create") {
            if (form.get("confirm") !== "yes")
                throw new Error("Approve these exact paused objects first.");
            if (adsEnvironment().ADS_COMPLETE_CREATION_ENABLED !== "true")
                throw new Error("Full creation is disabled. No Meta write was sent.");
            return { status: "ready", job: await createPostLaunch(db, config, id),
                message: "The target creative, campaign, ad set and ad were verified. All three delivery objects are PAUSED and appear in Ads Manager. Nothing was activated." };
        }
        if (operation === "review-correction")
            return { status: "ready", job: (await loadPostJob(db, id)),
                correction: await reviewCorrectedCampaign(db, config, id),
                message: "The exact original request returned a parameter rejection. Review the corrected paused request: budget sharing is explicitly off; account, names, budget, dates and ad remain unchanged." };
        if (operation === "create-correction") {
            if (form.get("confirmCorrection") !== "yes")
                throw new Error("Approve the corrected paused campaign and remaining paused steps first.");
            if (adsEnvironment().ADS_COMPLETE_CREATION_ENABLED !== "true")
                throw new Error("Paused creation is disabled.");
            return { status: "ready", job: await createCorrectedCampaign(db, config, id, String(form.get("hash") ?? "")),
                message: "The corrected campaign, ad set and ad were verified PAUSED. No activation was sent." };
        }
        if (operation === "review-activation") {
            const activation = await reviewPostActivation(db, config, id);
            return { status: "ready", job: (await loadPostJob(db, id)), activation,
                message: "Fresh live settings and exact child inventory verified. Activation approval expires in ten minutes. Review the full settings below." };
        }
        if (operation === "activate") {
            if (form.get("confirmSpend") !== "yes")
                throw new Error("Explicit approval of activation and potential spending is required.");
            if (adsEnvironment().ADS_ACTIVATION_ENABLED !== "true")
                throw new Error("Activation is disabled. No status update was sent.");
            return { status: "ready", job: await activatePostLaunch(db, config, id, String(form.get("hash") ?? "")),
                message: "Meta confirmed ACTIVE configured status on the ad, ad set and campaign. The approved schedule applies; Meta review and delivery are not guaranteed. Spending is possible." };
        }
        if (operation === "review-edited-age") {
            const editedActivation = await reviewEditedAgeLaunch(db, config, id);
            return { status: "ready", job: (await loadPostJob(db, id)), editedActivation,
                message: "The acknowledged age-25 edit was reviewed. All other returned settings match the original approval. The campaign remains paused; already-active children will not be resent." };
        }
        if (operation === "activate-edited-age") {
            if (form.get("confirmSpend") !== "yes")
                throw new Error("Approve the revised age range and potential spending first.");
            if (adsEnvironment().ADS_ACTIVATION_ENABLED !== "true")
                throw new Error("Activation is disabled.");
            return { status: "ready", job: await activateEditedAgeLaunch(db, config, id, String(form.get("hash") ?? "")),
                message: "The campaign and its children are configured ACTIVE with the approved age-25 revision and schedule. Meta review and delivery still apply." };
        }
        throw new Error("Unsupported launch operation.");
    }
    catch (issue) {
        console.error("Existing-post launch stopped", { operation, type: issue instanceof Error ? issue.name : "Unknown" });
        let job = previous.job;
        if (resource && id) {
            try {
                job = (await loadPostJob(resource.db, id));
            }
            catch (ledgerIssue) {
                console.error("Existing-post launch ledger refresh failed", { type: ledgerIssue instanceof Error ? ledgerIssue.name : "Unknown" });
                return { status: "error", message: "The launch and ledger refresh failed. Inspect the persistent ledger and Ads Manager before any retry." };
            }
        }
        const message = issue instanceof Error && !["TypeError", "SyntaxError", "TimeoutError", "AbortError"].includes(issue.name)
            ? issue.message : "The operation could not be verified. Inspect ledger status and Ads Manager; do not retry an uncertain write.";
        return { status: "error", job, message };
    }
    finally {
        (await resource?.db.close());
    }
}
