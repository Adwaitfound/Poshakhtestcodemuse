"use server";
import { adsEnvironment } from "@/ads/environment";
import { requireOperator } from "../../lib/auth";
import { creationAccounts,creationToken } from "../../lib/campaign-create";
import { fetchCreationAssets,type CreationAssets } from "../../lib/creation-assets";
export type AssetState = {
    status: "idle";
} | {
    status: "error";
    message: string;
} | {
    status: "ready";
    account: string;
    assets: CreationAssets;
};
export async function loadCreationAssets(_previous: AssetState, form: FormData): Promise<AssetState> {
    await requireOperator();
    try {
        const account = String(form.get("account") ?? "");
        if (!creationAccounts.some(id => id === account))
            throw new Error("Choose an approved account before loading assets.");
        const token = creationToken(adsEnvironment());
        if (!token)
            throw new Error("The Meta creation connection is not configured. Configure it privately on the server.");
        const assets = await fetchCreationAssets({ token, version: "v27.0", ids: [...creationAccounts] }, account);
        return { status: "ready", account, assets };
    }
    catch (issue) {
        console.error("Creation asset picker failed", { type: issue instanceof Error ? issue.name : "Unknown" });
        return { status: "error", message: issue instanceof Error && !["TypeError", "SyntaxError", "AbortError", "TimeoutError"].includes(issue.name)
                ? issue.message : "Assets could not be loaded. Check the Meta connection and try again." };
    }
}
