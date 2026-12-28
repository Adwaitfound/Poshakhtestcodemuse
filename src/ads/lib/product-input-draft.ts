import { productCategories,type ProductAudienceInput } from "./product-audiences";
export type ProductInputDraft = {
    account: string;
    inputs: ProductAudienceInput[];
};
export function readProductInputDraft(value: unknown): ProductInputDraft {
    if (!value || typeof value !== "object" || Array.isArray(value))
        throw new Error("Product recovery inputs are invalid.");
    const row = value as Record<string, unknown>;
    if (!["3802939053359868", "1556543769812764"].includes(String(row.account)) ||
        !Array.isArray(row.inputs) || row.inputs.length !== 3)
        throw new Error("Product recovery needs an approved account and three product slots.");
    const inputs = row.inputs.map((input: unknown): ProductAudienceInput => {
        if (!input || typeof input !== "object" || Array.isArray(input))
            throw new Error("Product input is invalid.");
        const item = input as Record<string, unknown>;
        const category = productCategories.find(category => category === item.category);
        if (typeof item.name !== "string" || item.name.length > 300 || typeof item.features !== "string" || item.features.length > 500 || !category) {
            throw new Error("Check product name, category and features before recovery can save.");
        }
        return { name: item.name, category, features: item.features };
    });
    return { account: String(row.account), inputs };
}
