export type Period = {
    since: string;
    until: string;
};
export type AccountReport = {
    id: string;
    name: string;
    currency: string;
    timezone: string;
    status: number;
    spend: number;
    purchases: number;
    purchaseValue: number;
    roas: number | null;
    cpa: number | null;
};
export type ShopifyReport = {
    domain: string;
    currency: string;
    timezone: string;
    orders: number;
    grossOrderValue: number;
};
export type Connection<T> = {
    status: "unconfigured";
    message: string;
} | {
    status: "error";
    message: string;
} | {
    status: "connected";
    data: T;
    fetchedAt: string;
};
export function reportingPeriod(now = new Date()): Period {
    const until = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - 1));
    const since = new Date(until);
    since.setUTCDate(since.getUTCDate() - 29);
    return { since: since.toISOString().slice(0, 10), until: until.toISOString().slice(0, 10) };
}
export function record(value: unknown): Record<string, unknown> {
    if (!value || typeof value !== "object" || Array.isArray(value)) {
        throw new Error("Provider returned an invalid object.");
    }
    return value as Record<string, unknown>;
}
export function list(value: unknown): unknown[] {
    if (!Array.isArray(value))
        throw new Error("Provider returned an invalid list.");
    return value;
}
export function text(value: unknown): string {
    if (typeof value !== "string" || !value)
        throw new Error("Provider returned a missing text field.");
    return value;
}
export function amount(value: unknown): number {
    if ((typeof value !== "string" && typeof value !== "number") || String(value).trim() === "") {
        throw new Error("Provider returned a missing numeric field.");
    }
    const result = Number(value);
    if (!Number.isFinite(result) || result < 0)
        throw new Error("Provider returned an invalid number.");
    return result;
}
export async function providerJson(response: Response, provider: string): Promise<unknown> {
    if (!response.ok) {
        throw new Error(`${provider} request failed (HTTP ${response.status}). Check access, API version and rate limits.`);
    }
    return response.json();
}
export function comparisonGate(accounts: AccountReport[]): string[] {
    const reasons = [
        "Account selection is locked until product mix, prospecting versus retargeting, attribution and tracking are reviewed.",
        "Historical performance does not guarantee future ROAS or sales."
    ];
    if (accounts.length !== 3)
        reasons.unshift("All three accounts must report successfully before comparison.");
    if (new Set(accounts.map(a => a.currency)).size > 1)
        reasons.unshift("Currencies differ. Do not combine spend or rank raw acquisition costs.");
    if (new Set(accounts.map(a => a.timezone)).size > 1)
        reasons.unshift("Account time zones differ; reporting boundaries are not identical.");
    if (accounts.some(a => a.status !== 1))
        reasons.unshift("At least one account is not active. Review eligibility in Meta.");
    if (accounts.some(a => a.purchases < 20))
        reasons.unshift("At least one account has fewer than 20 reported website purchases; evidence is limited. This is a review flag, not statistical proof.");
    return reasons;
}
