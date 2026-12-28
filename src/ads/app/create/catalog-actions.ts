"use server";
import { adsEnvironment } from "@/ads/environment";
import { requireOperator } from "../../lib/auth";
import { creationToken } from "../../lib/campaign-create";
import { inspectCatalogs,inspectProductSets } from "../../lib/catalog-check";
export type CatalogState = {
    status: "idle";
} | {
    status: "error";
    message: string;
} | {
    status: "ready";
    result: Awaited<ReturnType<typeof inspectCatalogs>>;
};
export async function checkCatalogs(): Promise<CatalogState> {
    await requireOperator();
    try {
        const token = creationToken(adsEnvironment());
        if (!token)
            throw new Error("The Meta creation connection is not configured.");
        return { status: "ready", result: await inspectCatalogs({ token, version: "v27.0" }) };
    }
    catch (issue) {
        console.error("Catalog comparison failed", { type: issue instanceof Error ? issue.name : "Unknown" });
        return { status: "error", message: issue instanceof Error && !["TypeError", "SyntaxError", "TimeoutError", "AbortError"].includes(issue.name)
                ? issue.message : "The catalog comparison failed. Check the Meta and storefront connections and retry." };
    }
}
export type ProductSetState = {
    status: "idle";
} | {
    status: "error";
    message: string;
} | {
    status: "ready";
    result: Awaited<ReturnType<typeof inspectProductSets>>;
};
export async function checkProductSets(_previous: ProductSetState, form: FormData): Promise<ProductSetState> {
    await requireOperator();
    try {
        const token = creationToken(adsEnvironment());
        if (!token)
            throw new Error("The Meta creation connection is not configured.");
        const catalogId = form.get("catalogId");
        if (typeof catalogId !== "string")
            throw new Error("Choose a valid catalog.");
        return { status: "ready", result: await inspectProductSets({ token, version: "v27.0" }, catalogId) };
    }
    catch (issue) {
        console.error("Product-set comparison failed", { type: issue instanceof Error ? issue.name : "Unknown" });
        return { status: "error", message: issue instanceof Error && !["TypeError", "SyntaxError", "TimeoutError", "AbortError"].includes(issue.name)
                ? issue.message : "The product sets could not be checked. Check the Meta and storefront connections." };
    }
}
