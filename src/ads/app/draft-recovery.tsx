"use client";
import { useEffect,useRef,useState } from "react";
import { readRecoveryDraft,saveRecoveryDraft,type RecoveryDraft } from "../lib/recovery-draft";
export default function DraftRecovery<T extends {
    account: string;
}>({ storageKey, account, value, validate, onResume, paused = false, scopeNote }: {
    storageKey: string;
    account: string;
    value: T;
    validate: (value: unknown) => T;
    onResume: (value: T) => void;
    paused?: boolean;
    scopeNote?: string;
}) {
    const [ready, setReady] = useState(false), [error, setError] = useState(""), [status, setStatus] = useState("");
    const [offer, setOffer] = useState<RecoveryDraft<T> | null>(null);
    const expected = useRef<string | null>(null), baseline = useRef(JSON.stringify(value));
    const current = useRef({ validate, onResume });
    current.current = { validate, onResume };
    const serialized = JSON.stringify(value);
    function load() {
        try {
            const raw = localStorage.getItem(storageKey);
            const draft = raw === null ? null : readRecoveryDraft(raw, current.current.validate);
            expected.current = raw;
            setOffer(draft);
            setError("");
            setReady(true);
            setStatus(draft ? "A recovery draft is available. Resume it or explicitly keep this form." : "Changes will be recovered on this device.");
        }
        catch (issue) {
            console.error("Draft recovery read failed", { type: issue instanceof Error ? issue.name : "Unknown" });
            setError(`Could not read recovery: ${issue instanceof Error ? issue.message : "Browser storage is unavailable."} Your saved copy was not overwritten. Check browser storage and use Read latest recovery draft; copy your form values before leaving if recovery stays unavailable.`);
            setReady(false);
        }
    }
    useEffect(() => {
        load();
        const changed = (event: StorageEvent) => {
            if (event.storageArea === localStorage && (event.key === storageKey || event.key === null)) {
                setReady(false);
                setError("Recovery storage changed in another tab. Read the latest draft before continuing autosave.");
            }
        };
        window.addEventListener("storage", changed);
        return () => window.removeEventListener("storage", changed);
        // The key defines this recovery stream; callbacks are read through current.
    }, [storageKey]);
    useEffect(() => {
        if (!ready || offer || paused || serialized === baseline.current)
            return;
        setStatus("Unsaved recovery changes...");
        let cancelled = false;
        const timer = setTimeout(async () => {
            let parsed: T;
            try {
                parsed = current.current.validate(JSON.parse(serialized));
            }
            catch (issue) {
                console.error("Recovery draft validation failed", { type: issue instanceof Error ? issue.name : "Unknown" });
                setStatus("Last valid recovery copy retained.");
                setError(`Recovery not updated: ${issue instanceof Error ? issue.message : "Fix invalid fields."}`);
                return;
            }
            try {
                const draft: RecoveryDraft<T> = { version: 1, revision: crypto.randomUUID(), savedAt: new Date().toISOString(), account, value: parsed };
                if (!navigator.locks)
                    throw new Error("This browser cannot safely coordinate draft autosave. Use explicit Save where available.");
                const previous = expected.current;
                await navigator.locks.request(storageKey, () => {
                    if (!cancelled)
                        expected.current = saveRecoveryDraft(localStorage, storageKey, previous, draft);
                });
                if (cancelled)
                    return;
                baseline.current = serialized;
                setStatus(`Recovery saved at ${new Date(draft.savedAt).toLocaleTimeString()}.`);
                setError("");
            }
            catch (issue) {
                console.error("Draft recovery save failed", { type: issue instanceof Error ? issue.name : "Unknown" });
                setReady(false);
                setStatus("Autosave stopped. Copy your form values before leaving if storage cannot be restored.");
                setError(`Recovery save failed: ${issue instanceof Error ? issue.message : "Browser storage is unavailable."} The previous valid recovery and explicit saved plan were not changed. Check available browser storage, then read the latest draft before continuing.`);
            }
        }, 750);
        return () => { cancelled = true; clearTimeout(timer); };
    }, [serialized, account, ready, offer, paused, storageKey]);
    return <section className="draft-recovery" aria-label="Draft recovery">
    <strong>Draft - not submitted</strong>
    <p className="fine" role="status">{paused ? "Recovery paused during approval or after a submitted/unknown outcome." : status}</p>
    {offer && <div>
      <p>Resume {offer.account.includes("/ads") ? "accounts" : "account"} ending {offer.account.split("/ads").map(id => id.slice(-4)).join(" & ")} from {new Date(offer.savedAt).toLocaleString()}? This replaces this form, not your explicit saved plan or any live ads.</p>
      <button type="button" className="secondary" disabled={paused || !ready} onClick={() => {
                try {
                    if (localStorage.getItem(storageKey) !== expected.current)
                        throw new Error("Recovery draft changed. Read the latest copy before resuming.");
                }
                catch (issue) {
                    console.error("Recovery resume blocked", { type: issue instanceof Error ? issue.name : "Unknown" });
                    setReady(false);
                    setError(issue instanceof Error ? issue.message : "Recovery storage could not be verified.");
                    return;
                }
                current.current.onResume(offer.value);
                baseline.current = JSON.stringify(offer.value);
                setOffer(null);
                setStatus("Draft resumed. Recheck all assets and settings; no approvals were restored.");
            }}>Resume recovery draft</button>{" "}
      <button type="button" className="text-button" disabled={paused || !ready} onClick={() => {
                setOffer(null);
                baseline.current = "";
                setStatus("Current form selected. Its valid changes will replace only the recovery copy.");
            }}>Keep this form instead</button>
    </div>}
    {error && <p className="error" role="alert">{error}</p>}
    {!ready && <button type="button" className="secondary" onClick={load}>Read latest recovery draft</button>}
    <details><summary>Where is this saved?</summary><p className="fine">{scopeNote ? `${scopeNote} ` : ""}This browser/device, for this app&apos;s single authorized operator. Includes the selected account and remains after sign-out. Recovery is separate from explicit Save, does not sync, and never restores approvals or submits ads. Invalid edits are not saved. Do not include credentials or customer information. Wait for “Recovery saved” before leaving. Concurrent tabs stop autosave when a change is detected; avoid editing the same draft in two tabs.</p></details>
  </section>;
}
