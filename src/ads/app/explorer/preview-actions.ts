"use server";
import { adsEnvironment } from "@/ads/environment";
import { requireOperator } from "../../lib/auth";
import { creationToken } from "../../lib/campaign-create";
import { metaConfig } from "../../lib/meta";
import { fetchMetaCreativePreview } from "../../lib/meta-creative-preview";
export type PreviewState = {
    status: "idle";
} | {
    status: "error";
    message: string;
} | {
    status: "ready";
    url: string;
};
export async function loadMetaPreview(_previous: PreviewState, form: FormData): Promise<PreviewState> {
    await requireOperator();
    try {
        const config = metaConfig(adsEnvironment()), token = creationToken(adsEnvironment());
        if (!config || !token)
            throw new Error("The Meta creation connection is not configured.");
        const url = await fetchMetaCreativePreview({ token, version: "v27.0", ids: config.ids }, String(form.get("account") ?? ""), String(form.get("creativeId") ?? ""));
        return { status: "ready", url };
    }
    catch (issue) {
        console.error("Meta creative preview unavailable", { type: issue instanceof Error ? issue.name : "Unknown" });
        return { status: "error", message: issue instanceof Error && !["TypeError", "SyntaxError", "TimeoutError", "AbortError"].includes(issue.name)
                ? issue.message : "The preview could not be loaded. Check your Meta connection and try again." };
    }
}
