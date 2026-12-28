import type { AccountReport,Period } from "./reporting";
export type AccountSuggestion = {
    period: Period;
    accounts: AccountReport[];
    candidateId: string | null;
    reason: string;
};
export function suggestAccount(accounts: AccountReport[], period: Period, allowedIds: readonly string[]): AccountSuggestion {
    if (accounts.length !== allowedIds.length || new Set(accounts.map(account => account.id)).size !== allowedIds.length ||
        accounts.some(account => !allowedIds.includes(account.id)))
        throw new Error("Both approved accounts must report before comparing.");
    if (accounts.some(account => account.status !== 1 || account.currency !== "INR" || account.timezone !== "Asia/Kolkata")) {
        return { period, accounts, candidateId: null, reason: "Accounts are not both active INR accounts in India time; review their eligibility before comparing." };
    }
    const eligible = accounts.filter(account => account.spend > 0 && account.purchases >= 20 && account.roas !== null);
    if (eligible.length !== accounts.length) {
        return { period, accounts, candidateId: null, reason: "Both accounts need at least 20 reported website purchases in this period for this screening rule. This threshold is a heuristic, not statistical proof." };
    }
    const ranked = [...eligible].sort((a, b) => (b.roas ?? 0) - (a.roas ?? 0));
    if (ranked[0]!.roas === ranked[1]!.roas) {
        return { period, accounts, candidateId: null, reason: "Both accounts have the same reported ROAS. The app cannot choose between them from this screening rule." };
    }
    return { period, accounts, candidateId: ranked[0]!.id,
        reason: "Higher historical Meta website-purchase ROAS among the two accounts meeting the 20-purchase screening threshold. Different audiences and tracking quality can invalidate this comparison." };
}
