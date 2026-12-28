"use server";
import { adsEnvironment } from "@/ads/environment";
import { requireOperator } from "../../lib/auth";
import { creationToken } from "../../lib/campaign-create";
import { fetchCreativeLibraryPage,type CreativeLibraryPage } from "../../lib/creative-library";
export type LibraryState = {
    status: "idle";
} | {
    status: "error";
    message: string;
} | {
    status: "ready";
    account: string;
    page: CreativeLibraryPage;
};
export async function loadCreativePage(_previous: LibraryState, form: FormData): Promise<LibraryState> {
    await requireOperator();
    try {
        const token = creationToken(adsEnvironment());
        if (!token)
            throw new Error("The Meta creation connection is not configured.");
        const account = String(form.get("account") ?? "");
        const page = await fetchCreativeLibraryPage({ token, version: "v27.0" }, account, String(form.get("cursor") ?? ""));
        return { status: "ready", account, page };
    }
    catch (issue) {
        console.error("Creative library lookup failed", { type: issue instanceof Error ? issue.name : "Unknown" });
        return { status: "error", message: issue instanceof Error && !["TypeError", "SyntaxError", "AbortError", "TimeoutError"].includes(issue.name)
                ? issue.message : "The creative library could not be loaded. Check the Meta connection and try again." };
    }
}
