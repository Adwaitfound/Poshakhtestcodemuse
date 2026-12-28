"use server";
import { adsEnvironment } from "@/ads/environment";
import { requireOperator } from "../../lib/auth";
import { creationToken } from "../../lib/campaign-create";
import { collectCampaignProposal } from "../../lib/campaign-proposal";
import type { CompleteCampaign } from "../../lib/complete-campaign";
import { metaConfig } from "../../lib/meta";
import { shopifyConfig } from "../../lib/shopify";
import { sourceCampaignDraft } from "../../lib/source-campaign-draft";
export type ProposalState = {
    status: "idle";
} | {
    status: "error";
    message: string;
} | {
    status: "ready";
    proposal: Awaited<ReturnType<typeof collectCampaignProposal>>;
};
export async function prepareCampaignProposal(): Promise<ProposalState> {
    await requireOperator();
    try {
        const meta = metaConfig(adsEnvironment());
        if (!meta)
            throw new Error("Meta reporting is not configured.");
        return { status: "ready", proposal: await collectCampaignProposal(meta, shopifyConfig(adsEnvironment())) };
    }
    catch (issue) {
        console.error("Campaign proposal failed", { type: issue instanceof Error ? issue.name : "Unknown" });
        return { status: "error", message: issue instanceof Error && !["TypeError", "SyntaxError", "TimeoutError", "AbortError"].includes(issue.name)
                ? issue.message : "The campaign proposal could not be assembled. Check reporting connections." };
    }
}
export type SourceDraftState = {
    status: "idle" | "error" | "ready";
    message: string;
    plan?: CompleteCampaign;
};
export async function prepareSourceDraft(_previous: SourceDraftState, form: FormData): Promise<SourceDraftState> {
    await requireOperator();
    try {
        const token = creationToken(adsEnvironment());
        if (!token)
            throw new Error("The creation connection is not configured.");
        const plan = await sourceCampaignDraft({ token, version: "v27.0" }, String(form.get("account") ?? ""), String(form.get("adId") ?? ""));
        return { status: "ready", plan, message: "Verified source account, creative, base storefront destination and accessible purchase pixel. Existing text variants and promotional settings remain unchanged; this does not select products from the shortlist. Review the full creative, proposed budget, broad targeting and seven-day schedule before copying into the paused form." };
    }
    catch (issue) {
        console.error("Source campaign draft failed", { type: issue instanceof Error ? issue.name : "Unknown" });
        return { status: "error", message: issue instanceof Error && !["TypeError", "SyntaxError", "TimeoutError", "AbortError"].includes(issue.name)
                ? issue.message : "The source could not be verified. No draft or Meta object was created." };
    }
}
