"use server";
import { requireOperator } from "../../lib/auth";
import { fetchStorefrontProducts,type StorefrontProductPage } from "../../lib/storefront-products";
export type StorefrontState = {
    status: "idle";
} | {
    status: "error";
    message: string;
} | {
    status: "ready";
    page: number;
    result: StorefrontProductPage;
};
export async function loadStorefrontPage(_previous: StorefrontState, form: FormData): Promise<StorefrontState> {
    await requireOperator();
    try {
        const raw = form.get("page");
        if (typeof raw !== "string" || !/^[1-9]\d{0,2}$/.test(raw))
            throw new Error("Choose a valid storefront page.");
        const page = Number(raw);
        return { status: "ready", page, result: await fetchStorefrontProducts(page) };
    }
    catch (issue) {
        console.error("Storefront product lookup failed", { type: issue instanceof Error ? issue.name : "Unknown" });
        return { status: "error", message: issue instanceof Error && !["TypeError", "SyntaxError", "TimeoutError", "AbortError"].includes(issue.name)
                ? issue.message : "The storefront could not be reached. Try again later." };
    }
}
