"use server";
import { adsEnvironment } from "@/ads/environment";
import { requireOperator } from "../../lib/auth";
import { creationToken } from "../../lib/campaign-create";
import { fetchRetargetingAudiences,type RetargetingAudience } from "../../lib/retargeting-audiences";
export type AudienceState = {
    status: "idle";
} | {
    status: "error";
    message: string;
} | {
    status: "ready";
    audiences: RetargetingAudience[];
};
export async function checkRetargetingAudiences(_previous: AudienceState, form: FormData): Promise<AudienceState> {
    await requireOperator();
    try {
        const account = form.get("account"), token = creationToken(adsEnvironment());
        if (typeof account !== "string")
            throw new Error("Choose an approved account.");
        if (!token)
            throw new Error("The Meta creation connection is not configured.");
        return { status: "ready", audiences: await fetchRetargetingAudiences({ token, version: "v27.0" }, account) };
    }
    catch (issue) {
        console.error("Retargeting audience inspection failed", { type: issue instanceof Error ? issue.name : "Unknown" });
        return { status: "error", message: issue instanceof Error && !["TypeError", "SyntaxError", "TimeoutError", "AbortError"].includes(issue.name)
                ? issue.message : "The audience list could not be retrieved. Check Meta access and retry later." };
    }
}
