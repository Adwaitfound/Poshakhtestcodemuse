export type RecoveryDraft<T> = {
    version: 1;
    revision: string;
    savedAt: string;
    account: string;
    value: T;
};
export type DraftStorage = Pick<Storage, "getItem" | "setItem">;
export function readRecoveryDraft<T extends {
    account: string;
}>(raw: string, validate: (value: unknown) => T): RecoveryDraft<T> {
    const item: unknown = JSON.parse(raw);
    if (!item || typeof item !== "object" || Array.isArray(item))
        throw new Error("Recovery draft is invalid. Existing storage was not replaced.");
    const row = item as Record<string, unknown>;
    if (row.version !== 1 || typeof row.revision !== "string" || !/^[a-zA-Z0-9-]{1,100}$/.test(row.revision) ||
        typeof row.savedAt !== "string" || !Number.isFinite(Date.parse(row.savedAt)) ||
        typeof row.account !== "string" || !/^\d{1,30}(?:\/\d{1,30})?$/.test(row.account))
        throw new Error("Recovery draft metadata is invalid. Existing storage was not replaced.");
    const value = validate(row.value);
    if (value.account !== row.account)
        throw new Error("Recovery draft account does not match its saved label.");
    return { version: 1, revision: row.revision, savedAt: row.savedAt, account: row.account, value };
}
export function saveRecoveryDraft<T>(storage: DraftStorage, key: string, expected: string | null, draft: RecoveryDraft<T>): string {
    if (storage.getItem(key) !== expected)
        throw new Error("Another tab changed this recovery draft. Reload its latest version before saving again.");
    const raw = JSON.stringify(draft);
    storage.setItem(key, raw);
    return raw;
}
