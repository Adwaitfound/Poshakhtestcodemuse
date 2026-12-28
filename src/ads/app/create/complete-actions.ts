"use server";
import { adsEnvironment } from "@/ads/environment";
import { adsLedgerConfigured,openAdsLedger } from "@/ads/ledger";
import { requireOperator } from "../../lib/auth";
import { checkCreationAccess,creationToken } from "../../lib/campaign-create";
import { checkCompleteAssets,completeStepRequest,sendCompleteStep,validateCompleteCampaign,verifyCreatedStep,type CompleteCampaign,type CreationStep } from "../../lib/complete-campaign";
import { beginInitialAttempt,cancelUnsubmittedJob,claimRetry,confirmCompleteStep,getPendingVerification,prepareCompleteLedger,recordCompleteJob,recordReturnedId,settleAttempt } from "../../lib/complete-ledger";
import { fetchCreativeReview,type CreativeReview } from "../../lib/creative-review";
export type CompleteState = {
    status: "idle" | "error" | "created" | "uncertain";
    message: string;
    ids?: {
        campaign?: string;
        adset?: string;
        ad?: string;
    };
};
export type CreativeReviewState = {
    status: "idle" | "error" | "ready";
    message: string;
    creative?: CreativeReview;
};
export async function retryPausedStep(_previous: CompleteState, form: FormData): Promise<CompleteState> {
    await requireOperator();
    let claimed = false;
    try {
        const jobId = String(form.get("jobId") ?? ""), step = form.get("step");
        if (!/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(jobId) ||
            (step !== "campaign" && step !== "adset" && step !== "ad"))
            throw new Error("Invalid retry request.");
        if (form.get("confirm") !== "yes")
            throw new Error("Confirm the exact request before retrying.");
        if (adsEnvironment().ADS_COMPLETE_CREATION_ENABLED !== "true" || false || false) {
            throw new Error("Full creation and its retry are disabled or unavailable outside the local app.");
        }
        const token = creationToken(adsEnvironment());
        if (!token || !adsLedgerConfigured())
            throw new Error("A creation token and existing persistent ledger are required.");
        const db = await openAdsLedger();
        try {
            (await prepareCompleteLedger(db));
            const retry = (await claimRetry(db, jobId, step, String(form.get("request") ?? ""), Date.now()));
            claimed = true;
            try {
                const config = { token, version: "v27.0" };
                await checkCreationAccess(config, retry.account);
                if (retry.campaignId)
                    await verifyCreatedStep(config, retry.account, "campaign", retry.campaignId, undefined);
                if (step === "ad") {
                    if (!retry.parentId || !retry.campaignId)
                        throw new Error("The ad's parents could not be verified.");
                    await verifyCreatedStep(config, retry.account, "adset", retry.parentId, retry.campaignId);
                }
                const id = await sendCompleteStep(config, retry.account, retry.request);
                (await recordReturnedId(db, jobId, step, id));
                await verifyCreatedStep(config, retry.account, step, id, retry.parentId);
                (await confirmCompleteStep(db, jobId, step, id));
                return { status: "created", message: `Meta confirmed the ${step} is paused and linked correctly. Refresh the ledger. No later steps were started.` };
            }
            finally {
                (await settleAttempt(db, jobId, step, new Date().toISOString()));
            }
        }
        finally {
            (await db.close());
        }
    }
    catch (issue) {
        console.error("Paused creation retry stopped", { claimed, type: issue instanceof Error ? issue.name : "Unknown" });
        if (claimed)
            return { status: "uncertain", message: "The retry stopped; it may have reached Meta. Refresh and inspect the ledger and Ads Manager. No later steps were started." };
        return { status: "error", message: issue instanceof Error && !["TypeError", "SyntaxError", "AbortError", "TimeoutError"].includes(issue.name)
                ? issue.message : "The retry could not be started. No Meta request was sent." };
    }
}
export async function cancelUnsubmittedCreation(_previous: CompleteState, form: FormData): Promise<CompleteState> {
    await requireOperator();
    try {
        const jobId = String(form.get("jobId") ?? "");
        if (!/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(jobId))
            throw new Error("Invalid creation request ID.");
        if (form.get("confirm") !== "yes")
            throw new Error("Confirm cancellation of this unsubmitted request.");
        if (!adsLedgerConfigured())
            throw new Error("An existing shared approval database is required.");
        const db = await openAdsLedger();
        try {
            (await prepareCompleteLedger(db));
            (await cancelUnsubmittedJob(db, jobId, new Date().toISOString()));
            return { status: "created", message: "The unsubmitted request was cancelled in the shared approval ledger. No Meta request was sent. Refresh to see the updated status." };
        }
        finally {
            (await db.close());
        }
    }
    catch (issue) {
        console.error("Unsubmitted creation cancellation failed", { type: issue instanceof Error ? issue.name : "Unknown" });
        return { status: "error", message: issue instanceof Error && !["TypeError", "SyntaxError", "AbortError", "TimeoutError"].includes(issue.name)
                ? issue.message : "The request could not be cancelled. No Meta request was sent." };
    }
}
export async function reviewCreative(_previous: CreativeReviewState, form: FormData): Promise<CreativeReviewState> {
    await requireOperator();
    try {
        const token = creationToken(adsEnvironment());
        if (!token)
            throw new Error("The Meta creation connection is not configured.");
        const creative = await fetchCreativeReview({ token, version: "v27.0" }, String(form.get("account") ?? ""), String(form.get("creativeId") ?? ""));
        return { status: "ready", message: "Review the returned creative details and variants before approving.", creative };
    }
    catch (issue) {
        console.error("Creative review unavailable", { type: issue instanceof Error ? issue.name : "Unknown" });
        return { status: "error", message: issue instanceof Error && !["TypeError", "SyntaxError", "AbortError", "TimeoutError"].includes(issue.name)
                ? issue.message : "The creative could not be reviewed. Check Meta access and try again." };
    }
}
export async function verifyPendingCreation(_previous: CompleteState, form: FormData): Promise<CompleteState> {
    await requireOperator();
    try {
        const jobId = String(form.get("jobId") ?? ""), raw = form.get("step");
        if (!/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(jobId))
            throw new Error("Invalid creation request ID.");
        if (raw !== "campaign" && raw !== "adset" && raw !== "ad")
            throw new Error("Invalid creation step.");
        const token = creationToken(adsEnvironment());
        if (!token || !adsLedgerConfigured())
            throw new Error("A creation token and persistent ledger are required.");
        const db = await openAdsLedger();
        try {
            const object = (await getPendingVerification(db, jobId, raw));
            await verifyCreatedStep({ token, version: "v27.0" }, object.account, raw, object.id, object.parentId);
            (await confirmCompleteStep(db, jobId, raw, object.id));
            return { status: "created", message: `Meta confirmed the ${raw} is paused and linked correctly. Refresh to see the ledger. This did not create or resume any remaining steps.` };
        }
        finally {
            (await db.close());
        }
    }
    catch (issue) {
        console.error("Pending creation verification failed", { type: issue instanceof Error ? issue.name : "Unknown" });
        return { status: "error", message: issue instanceof Error && !["TypeError", "SyntaxError", "AbortError", "TimeoutError"].includes(issue.name)
                ? issue.message : "The object could not be verified. No Meta update was sent." };
    }
}
export async function createCompleteCampaign(_previous: CompleteState, form: FormData): Promise<CompleteState> {
    await requireOperator();
    const ids: {
        campaign?: string;
        adset?: string;
        ad?: string;
    } = {};
    let step: CreationStep | null = null;
    let recorded = false;
    try {
        if (form.get("confirm") !== "yes")
            throw new Error("Confirm the exact campaign details before creating.");
        const audience = form.get("audience"), gender = form.get("gender");
        if (audience !== "manual" && audience !== "advantage")
            throw new Error("Invalid audience selection.");
        if (gender !== "all" && gender !== "women" && gender !== "men")
            throw new Error("Invalid gender selection.");
        const plan: CompleteCampaign = validateCompleteCampaign({
            requestId: String(form.get("requestId") ?? ""), account: String(form.get("account") ?? ""),
            campaign: String(form.get("campaign") ?? ""), adset: String(form.get("adset") ?? ""), ad: String(form.get("ad") ?? ""),
            budget: String(form.get("budget") ?? ""), start: String(form.get("start") ?? ""), end: String(form.get("end") ?? ""),
            pixelId: String(form.get("pixelId") ?? ""), creativeId: String(form.get("creativeId") ?? ""),
            conversionDomain: String(form.get("conversionDomain") ?? ""), audience, country: "IN",
            minAge: Number(form.get("minAge")), maxAge: Number(form.get("maxAge")), gender
        });
        if (adsEnvironment().ADS_COMPLETE_CREATION_ENABLED !== "true")
            throw new Error("Full campaign creation is disabled.");
        const token = creationToken(adsEnvironment());
        if (!token || !adsLedgerConfigured())
            throw new Error("A creation token and shared approval database are required.");
        const config = { token, version: "v27.0" };
        await checkCreationAccess(config, plan.account);
        await checkCompleteAssets(config, plan);
        const fingerprint = String(form.get("creativeFingerprint") ?? "");
        if (!/^[a-f0-9]{64}$/.test(fingerprint))
            throw new Error("Review the selected creative before creating the campaign.");
        const creative = await fetchCreativeReview(config, plan.account, plan.creativeId);
        if (creative.fingerprint !== fingerprint)
            throw new Error("The creative changed since review. Review it again before creating.");
        const db = await openAdsLedger();
        try {
            (await prepareCompleteLedger(db));
            if (!(await recordCompleteJob(db, plan, new Date().toISOString())))
                return { status: "uncertain", message: "This request already exists. Inspect the ledger and Ads Manager; no new request was sent." };
            for (const current of ["campaign", "adset", "ad"] as const) {
                step = current;
                const request = completeStepRequest(plan, current, ids);
                (await beginInitialAttempt(db, plan.requestId, current, request));
                recorded = true;
                try {
                    const id = await sendCompleteStep(config, plan.account, request);
                    ids[current] = id;
                    (await recordReturnedId(db, plan.requestId, current, id));
                    await verifyCreatedStep(config, plan.account, current, id, current === "adset" ? ids.campaign : current === "ad" ? ids.adset : undefined);
                    (await confirmCompleteStep(db, plan.requestId, current, id));
                    recorded = false;
                }
                finally {
                    (await settleAttempt(db, plan.requestId, current, new Date().toISOString()));
                }
            }
            return { status: "created", message: "Meta confirmed the campaign, ad set and ad have PAUSED configured status and the expected parent relationships. Review their settings in Ads Manager before any activation.", ids };
        }
        finally {
            (await db.close());
        }
    }
    catch (issue) {
        console.error("Complete campaign creation stopped", { step, recorded, type: issue instanceof Error ? issue.name : "Unknown" });
        if (step)
            return { status: "uncertain", ids, message: `Creation stopped at ${step}. ${recorded ? "The request may have reached Meta." : "Earlier objects may already exist."} Check Ads Manager and the shared approval ledger before trying again; do not retry blindly.` };
        return { status: "error", message: issue instanceof Error && !["TypeError", "SyntaxError", "AbortError", "TimeoutError"].includes(issue.name)
                ? issue.message : "Creation preflight failed. No creation request was sent." };
    }
}
