"use server";
import { adsEnvironment } from "@/ads/environment";
import { requireOperator } from "../../lib/auth";
import { selectDates,shopifyDateLimit,shopifyPeriodAvailable } from "../../lib/dates";
import { fetchProductDemand } from "../../lib/product-demand";
import { shopifyConfig } from "../../lib/shopify";
export type DemandState = {
    status: "idle";
} | {
    status: "error";
    message: string;
} | {
    status: "ready";
    result: Awaited<ReturnType<typeof fetchProductDemand>>;
};
export async function checkProductDemand(_previous: DemandState, form: FormData): Promise<DemandState> {
    await requireOperator();
    try {
        const range = form.get("range"), since = form.get("since"), until = form.get("until");
        if (typeof range !== "string" || (since !== null && typeof since !== "string") ||
            (until !== null && typeof until !== "string"))
            throw new Error("Invalid report selection.");
        const selection = selectDates({ range, ...(since ? { since } : {}), ...(until ? { until } : {}) });
        if (!selection.period || !shopifyPeriodAvailable(selection.period))
            throw new Error(shopifyDateLimit);
        const config = shopifyConfig(adsEnvironment());
        if (!config)
            throw new Error("Shopify is not configured.");
        return { status: "ready", result: await fetchProductDemand(config, selection.period) };
    }
    catch (issue) {
        console.error("Product demand lookup failed", { type: issue instanceof Error ? issue.name : "Unknown" });
        return { status: "error", message: issue instanceof Error && !["TypeError", "SyntaxError", "TimeoutError", "AbortError"].includes(issue.name)
                ? issue.message : "Product demand could not be retrieved. Check Shopify and storefront access." };
    }
}
