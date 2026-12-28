"use server";
import { adsEnvironment } from "@/ads/environment";
import { requireOperator } from "../../lib/auth";
import { creationToken } from "../../lib/campaign-create";
import { fetchCreationPermissions,type CreationPermissions } from "../../lib/creation-permissions";
export type PermissionState = {
    status: "idle";
} | {
    status: "error";
    message: string;
} | {
    status: "checked";
    permissions: CreationPermissions;
};
export async function checkPermissions(): Promise<PermissionState> {
    await requireOperator();
    try {
        const token = creationToken(adsEnvironment());
        if (!token)
            throw new Error("No creation token is configured.");
        return { status: "checked", permissions: await fetchCreationPermissions({ token, version: "v27.0" }) };
    }
    catch (issue) {
        console.error("Meta permission check failed", { type: issue instanceof Error ? issue.name : "Unknown" });
        return { status: "error", message: issue instanceof Error && !["TypeError", "SyntaxError", "AbortError", "TimeoutError"].includes(issue.name)
                ? issue.message : "The permission check failed. Check the Meta connection and try again." };
    }
}
