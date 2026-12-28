"use server";
import { requireOperator } from "../../lib/auth";
import { buildAutomaticPlan,type AutomaticPlan } from "../../lib/automatic-plan";
import { checkCatalogs,checkProductSets } from "./catalog-actions";
import { compareAccounts,compareCreatives } from "./suggestion-actions";
export type AutomaticPlanState = {
    status: "idle";
} | {
    status: "ready";
    plan: AutomaticPlan;
};
export async function prepareAutomaticPlan(): Promise<AutomaticPlanState> {
    await requireOperator();
    const plan = await buildAutomaticPlan({
        accounts: async () => {
            const result = await compareAccounts();
            return result.status === "ready" ? { status: "ready", value: result.suggestion } :
                { status: "error", message: result.status === "error" ? result.message : "Account comparison did not run." };
        },
        catalog: async () => {
            const result = await checkCatalogs();
            return result.status === "ready" ? { status: "ready", value: result.result } :
                { status: "error", message: result.status === "error" ? result.message : "Catalog comparison did not run." };
        },
        creative: async (account) => {
            const form = new FormData();
            form.set("account", account);
            const result = await compareCreatives({ status: "idle" }, form);
            return result.status === "ready" ? { status: "ready", value: result.suggestion } :
                { status: "error", message: result.status === "error" ? result.message : "Creative screening did not run." };
        },
        productSets: async (catalogId) => {
            const form = new FormData();
            form.set("catalogId", catalogId);
            const result = await checkProductSets({ status: "idle" }, form);
            return result.status === "ready" ? { status: "ready", value: result.result } :
                { status: "error", message: result.status === "error" ? result.message : "Product-set comparison did not run." };
        }
    });
    return { status: "ready", plan };
}
