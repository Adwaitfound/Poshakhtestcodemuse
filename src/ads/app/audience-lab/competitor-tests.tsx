"use client";
import { useEffect,useRef,useState,type FormEvent } from "react";
import { appendCompetitorTest,canSaveCompetitorDraft,competitorBriefLimit,competitorTestAccounts,competitorTestBrief,competitorTestsLimit,competitorTestsStorageKey,loadCompetitorTests,localObservationToday,readCompetitorTest,removeCompetitorTest,saveCompetitorTests,updateOwnTestEvidence,type CompetitorTest,type OwnTestEvidence } from "../../lib/competitor-tests";
type Draft = {
    sourceUrl: string;
    brand: string;
    observedHook: string;
    observedOffer: string;
    observedFormat: string;
    observedCta: string;
    observationDate: string;
    hypothesis: string;
    originalBrief: string;
    variable: string;
    targetCpa: string;
    targetRoas: string;
    minPurchases: string;
};
const emptyDraft: Draft = {
    sourceUrl: "", brand: "", observedHook: "", observedOffer: "", observedFormat: "", observedCta: "", observationDate: "",
    hypothesis: "", originalBrief: "", variable: "", targetCpa: "", targetRoas: "", minPurchases: ""
};
function OwnEvidenceForm({ entry, ready, onSave }: {
    entry: CompetitorTest;
    ready: boolean;
    onSave: (id: string, evidence: OwnTestEvidence) => void;
}) {
    const [evidence, setEvidence] = useState(entry.ownEvidence);
    useEffect(() => {
        setEvidence({ result: entry.ownEvidence.result, decision: entry.ownEvidence.decision, runReference: entry.ownEvidence.runReference });
    }, [entry.ownEvidence.result, entry.ownEvidence.decision, entry.ownEvidence.runReference]);
    return <form className="space-y-2 rounded border p-3" onSubmit={event => {
            event.preventDefault();
            onSave(entry.id, evidence);
        }}>
    <h4 className="font-semibold">Our own test evidence and decision</h4>
    <p>These are our results, not competitor performance. Optional; save explicitly on this browser.</p>
    <label className="block">Our test result
      <textarea className="block w-full rounded border p-2" maxLength={1000} value={evidence.result} onChange={event => setEvidence(current => ({ ...current, result: event.target.value }))}/>
    </label>
    <label className="block">Our decision
      <textarea className="block w-full rounded border p-2" maxLength={1000} value={evidence.decision} onChange={event => setEvidence(current => ({ ...current, decision: event.target.value }))}/>
    </label>
    <label className="block">Our test run ID or link (optional, plain text)
      <input className="block w-full rounded border p-2" maxLength={500} value={evidence.runReference} onChange={event => setEvidence(current => ({ ...current, runReference: event.target.value }))}/>
    </label>
    <button className="rounded border px-3 py-2" type="submit" disabled={!ready}>Save our evidence</button>
  </form>;
}
export default function CompetitorTests({ account, onApply }: {
    account: string;
    onApply: (brief: string) => void;
}) {
    const [draft, setDraft] = useState<Draft>(emptyDraft);
    const [today, setToday] = useState("");
    const [draftAccount, setDraftAccount] = useState(account);
    const [entries, setEntries] = useState<CompetitorTest[]>([]);
    const [ready, setReady] = useState(false);
    const [error, setError] = useState("");
    const [message, setMessage] = useState("");
    const [confirmRemoval, setConfirmRemoval] = useState("");
    const expectedRaw = useRef<string | null>(null);
    const approved = competitorTestAccounts.some(id => id === account);
    function reload() {
        try {
            const loaded = loadCompetitorTests(window.localStorage);
            expectedRaw.current = loaded.raw;
            setEntries(loaded.entries);
            setReady(true);
            setError("");
            setConfirmRemoval("");
            setMessage("Saved notebook loaded. The new-entry draft was kept; unsaved evidence edits may be replaced by loaded values.");
        }
        catch {
            setReady(false);
            setError("Saved notebook could not be read or is invalid. It was not overwritten; check browser storage.");
        }
    }
    useEffect(() => {
        const date = localObservationToday();
        setToday(date);
        setDraft(current => ({ ...current, observationDate: current.observationDate || date }));
        reload();
        function changed(event: StorageEvent) {
            if (event.storageArea === window.localStorage && (event.key === competitorTestsStorageKey || event.key === null)) {
                setReady(false);
                setError("Notebook changed in another tab. Reload saved entries before saving or removing.");
            }
        }
        window.addEventListener("storage", changed);
        return () => window.removeEventListener("storage", changed);
    }, []);
    function update(key: keyof Draft, value: string) {
        setDraft(current => ({ ...current, [key]: value }));
    }
    function save(event: FormEvent<HTMLFormElement>) {
        event.preventDefault();
        if (!ready || !canSaveCompetitorDraft(draftAccount, account))
            return;
        try {
            if (!draft.observationDate || !draft.observedCta.trim())
                throw new Error("Observation date and observed CTA are required for new entries.");
            const entry = readCompetitorTest({
                ...draft, id: crypto.randomUUID(), savedAt: new Date().toISOString(), account,
                targetCpa: Number(draft.targetCpa), targetRoas: Number(draft.targetRoas), minPurchases: Number(draft.minPurchases)
            });
            competitorTestBrief(entry);
            const next = appendCompetitorTest(entries, entry);
            expectedRaw.current = saveCompetitorTests(window.localStorage, expectedRaw.current, next);
            setEntries(next);
            setDraft({ ...emptyDraft, observationDate: localObservationToday() });
            setError("");
            setMessage("Entry saved on this browser only. No campaign or parent plan was saved.");
        }
        catch (issue) {
            setError(issue instanceof Error ? issue.message : "Entry could not be saved; browser storage may be unavailable.");
        }
    }
    function saveEvidence(id: string, evidence: OwnTestEvidence) {
        if (!ready || !approved)
            return;
        try {
            const next = updateOwnTestEvidence(entries, id, account, evidence);
            expectedRaw.current = saveCompetitorTests(window.localStorage, expectedRaw.current, next);
            setEntries(next);
            setError("");
            setMessage("Our test evidence saved on this browser only.");
        }
        catch (issue) {
            setError(issue instanceof Error ? issue.message : "Our test evidence could not be saved.");
        }
    }
    function apply(entry: CompetitorTest) {
        if (!approved || entry.account !== account)
            return;
        try {
            const brief = competitorTestBrief(entry);
            onApply(brief);
            setError("");
            setMessage("Original brief transferred; the parent plan has not been saved automatically.");
        }
        catch (issue) {
            setError(issue instanceof Error ? issue.message : "Brief could not be transferred.");
        }
    }
    function remove(id: string) {
        if (!ready || confirmRemoval !== id)
            return;
        try {
            const next = removeCompetitorTest(entries, id);
            expectedRaw.current = saveCompetitorTests(window.localStorage, expectedRaw.current, next);
            setEntries(next);
            setConfirmRemoval("");
            setError("");
            setMessage("Entry removed from this browser.");
        }
        catch (issue) {
            setError(issue instanceof Error ? issue.message : "Entry could not be removed; browser storage may be unavailable.");
        }
    }
    const field = (key: keyof Draft, label: string, maxLength: number, multiline = false) => (<label className="block">
      <span className="block font-medium">{label}</span>
      {multiline
            ? <textarea className="w-full rounded border p-2" value={draft[key]} maxLength={maxLength} required onChange={event => update(key, event.target.value)}/>
            : <input className="w-full rounded border p-2" value={draft[key]} maxLength={maxLength} required onChange={event => update(key, event.target.value)}/>}
    </label>);
    const metric = (key: "targetCpa" | "targetRoas" | "minPurchases", label: string, step: string) => (<label className="block">
      <span className="block font-medium">{label}</span>
      <input className="w-full rounded border p-2" type="number" min={step === "1" ? "1" : "0.01"} max="1000000000" step={step} required value={draft[key]} onChange={event => update(key, event.target.value)}/>
    </label>);
    return <section className="space-y-4 rounded border p-4" aria-labelledby="competitor-tests-title">
    <h2 id="competitor-tests-title" className="text-xl font-semibold">Competitor-inspired test notebook</h2>
    <p>Manually record public Ad Library observations and your own original ideas. Do not copy creative content.
      An ad running for a long time is not proof of success; private competitor spend, profit and ROAS are unknown.
      This notebook does not scrape or download ads.</p>
    <p>Entries stay on this browser/device only, may be lost if storage is cleared, and are not shared or launched.
      Maximum {competitorTestsLimit} entries across approved lab accounts. Save evidence edits before switching accounts.</p>
    <p>Older entries remain available; if an older brief exceeds the plan limit, create a shorter new entry to transfer it.</p>
    {!approved && <p role="alert">Select an approved lab account before saving a test.</p>}
    {error && <p role="alert">{error}</p>}
    {message && <p role="status">{message}</p>}
    <button type="button" className="rounded border px-3 py-2" onClick={reload}>Reload saved entries</button>
    <details>
      <summary className="cursor-pointer font-semibold">Create a test entry</summary>
      <form className="mt-3 space-y-3" onSubmit={save}>
        <p>Draft account: {draftAccount || "Not selected"}</p>
        {draftAccount !== account && <div role="alert">
          <p>Account changed. This draft remains tied to {draftAccount || "no account"} and cannot be saved for {account || "no account"}.
            Return to the draft account or discard it before starting for the current account.</p>
          <button type="button" className="rounded border px-3 py-2" onClick={() => {
                setDraft({ ...emptyDraft, observationDate: localObservationToday() });
                setDraftAccount(account);
                setError("");
                setMessage("Previous draft discarded; a new account draft is ready.");
            }}>Discard draft and start for current account</button>
        </div>}
        <p>The complete hypothesis and creative brief, variable and success criteria must fit the {competitorBriefLimit}-character plan limit. Nothing is truncated.</p>
        {field("sourceUrl", "Public Facebook Ad Library source link", 2048)}
        {field("brand", "Brand", 120)}
        <label className="block"><span className="block font-medium">Observation date</span>
          <input className="w-full rounded border p-2" type="date" required max={today || undefined} onFocus={() => setToday(localObservationToday())} value={draft.observationDate} onChange={event => update("observationDate", event.target.value)}/>
        </label>
        {field("observedHook", "Observed hook (describe in your own words)", 500, true)}
        {field("observedOffer", "Observed offer (describe in your own words)", 500, true)}
        {field("observedFormat", "Observed format (describe in your own words)", 500, true)}
        {field("observedCta", "Observed call to action (describe in your own words)", 500, true)}
        {field("hypothesis", "Your hypothesis", 1000, true)}
        {field("originalBrief", "Your original creative brief", 2000, true)}
        <label className="block"><span className="block font-medium">Change only this variable</span>
          <select className="w-full rounded border p-2" required value={draft.variable} onChange={event => update("variable", event.target.value)}>
            <option value="">Choose one</option><option value="hook">Hook</option>
            <option value="offer">Offer</option><option value="format">Format</option>
          </select>
        </label>
        <p>Success criteria for our own results (all three):</p>
        {metric("targetCpa", "Maximum CPA", "0.01")}
        {metric("targetRoas", "Minimum ROAS", "0.01")}
        {metric("minPurchases", "Minimum purchases", "1")}
        <button className="rounded border px-3 py-2" type="submit" disabled={!ready || !canSaveCompetitorDraft(draftAccount, account) || entries.length >= competitorTestsLimit}>
          Save entry on this browser
        </button>
      </form>
    </details>
    <h3 className="font-semibold">Saved entries for this account</h3>
    {ready && entries.filter(entry => entry.account === account).length === 0 && <p>No saved entries for this account.</p>}
    {entries.filter(entry => entry.account === account).map(entry => <details key={entry.id} className="rounded border p-3">
      <summary className="cursor-pointer">{entry.brand} — {new Date(entry.savedAt).toLocaleString()}</summary>
      <div className="space-y-2 break-words pt-2">
        <p>Account: {entry.account}</p>
        <p>Source: <a className="underline" href={entry.sourceUrl} target="_blank" rel="noopener noreferrer">Open public Ad Library link</a></p>
        <p>Observed hook: {entry.observedHook}</p><p>Observed offer: {entry.observedOffer}</p>
        <p>Observed format: {entry.observedFormat}</p>
        <p>Observed CTA: {entry.observedCta || "Not recorded"}</p>
        <p>Observation date: {entry.observationDate || "Not recorded"}</p>
        <p>Hypothesis: {entry.hypothesis}</p>
        <p>Original brief: {entry.originalBrief}</p><p>One variable: {entry.variable}</p>
        <p>Our success criteria: CPA ≤ {entry.targetCpa}; ROAS ≥ {entry.targetRoas}; purchases ≥ {entry.minPurchases}.</p>
        <button type="button" className="rounded border px-3 py-2" onClick={() => apply(entry)}>
          Transfer original brief to plan
        </button>
        <OwnEvidenceForm entry={entry} ready={ready} onSave={saveEvidence}/>
        {confirmRemoval === entry.id
                ? <div className="space-x-2"><p>Remove this saved entry? This cannot be undone.</p>
              <button type="button" className="rounded border px-3 py-2" disabled={!ready} onClick={() => remove(entry.id)}>Confirm removal</button>
              <button type="button" className="rounded border px-3 py-2" onClick={() => setConfirmRemoval("")}>Cancel</button>
            </div>
                : <button type="button" className="rounded border px-3 py-2" disabled={!ready} onClick={() => setConfirmRemoval(entry.id)}>Remove…</button>}
      </div>
    </details>)}
  </section>;
}
