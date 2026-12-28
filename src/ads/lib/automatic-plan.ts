import type { AccountSuggestion } from "./account-suggestion";
import type { CatalogComparison,inspectProductSets } from "./catalog-check";
import type { CreativeSuggestion } from "./creative-suggestion";
type Result<T> = {
    status: "ready";
    value: T;
} | {
    status: "error";
    message: string;
};
export type CatalogResult = {
    storefrontCount: number;
    availableCount: number;
    catalogs: CatalogComparison[];
};
export type AutomaticPlan = {
    accounts: Result<AccountSuggestion>;
    creative: Result<CreativeSuggestion> | {
        status: "blocked";
        message: string;
    };
    catalog: Result<CatalogResult>;
    fullMatchCatalogs: CatalogComparison[];
    productSets: {
        catalogId: string;
        result: Result<Awaited<ReturnType<typeof inspectProductSets>>>;
    }[];
};
export async function buildAutomaticPlan(deps: {
    accounts: () => Promise<Result<AccountSuggestion>>;
    creative: (account: string) => Promise<Result<CreativeSuggestion>>;
    catalog: () => Promise<Result<CatalogResult>>;
    productSets: (catalogId: string) => Promise<Result<Awaited<ReturnType<typeof inspectProductSets>>>>;
}): Promise<AutomaticPlan> {
    const [accounts, catalog] = await Promise.all([deps.accounts(), deps.catalog()]);
    const account = accounts.status === "ready" ? accounts.value.candidateId : null;
    const creative = account ? await deps.creative(account) :
        { status: "blocked" as const, message: "Creative screening needs a selected account; the account comparison did not select one." };
    const fullMatchCatalogs = catalog.status === "ready" && catalog.value.availableCount > 0
        ? catalog.value.catalogs.filter(item => item.matchingProducts === catalog.value.availableCount &&
            item.inStockProducts === catalog.value.availableCount)
        : [];
    const productSets: AutomaticPlan["productSets"] = [];
    for (const match of fullMatchCatalogs) {
        productSets.push({ catalogId: match.id, result: await deps.productSets(match.id) });
    }
    return { accounts, creative, catalog, fullMatchCatalogs, productSets };
}
