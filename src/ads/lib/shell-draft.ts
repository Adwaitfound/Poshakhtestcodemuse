export function readShellDraft(value: unknown): {
    account: string;
    name: string;
} {
    if (!value || typeof value !== "object" || Array.isArray(value))
        throw new Error("Campaign-shell recovery draft is invalid.");
    const row = value as Record<string, unknown>;
    if (typeof row.account !== "string" || !["3802939053359868", "1556543769812764"].includes(row.account) ||
        typeof row.name !== "string" || row.name.length > 200)
        throw new Error("Choose an approved account and a campaign name up to 200 characters.");
    return { account: row.account, name: row.name };
}
