"use client";
import { useEffect,useState } from "react";
import { completeDraftKey,draftIssues,emptyCompleteDraft,readCompleteDraft,type CompleteDraft } from "../../lib/campaign-draft";
import { storefrontProductUrl } from "../../lib/storefront-products";
import ChangeReview from "../change-review";
import DraftRecovery from "../draft-recovery";
import CreativeLibrary from "./creative-library";
import StorefrontBrowser from "./storefront-browser";
export default function CompleteDraftForm() {
    const [draft, setDraft] = useState<CompleteDraft>(emptyCompleteDraft);
    const [ready, setReady] = useState(false);
    const [message, setMessage] = useState("");
    const [error, setError] = useState("");
    useEffect(() => {
        try {
            const saved = localStorage.getItem(completeDraftKey);
            if (saved !== null) {
                setDraft(readCompleteDraft(JSON.parse(saved)));
                setMessage("Saved campaign draft loaded from this browser.");
            }
        }
        catch (issue) {
            console.error("Planning notes read failed", { type: issue instanceof Error ? issue.name : "Unknown" });
            setError("Saved draft could not be read. It has not been overwritten.");
        }
        setReady(true);
    }, []);
    function update<K extends keyof CompleteDraft>(key: K, value: CompleteDraft[K]) {
        setDraft(current => ({ ...current, [key]: value }));
        setMessage("Unsaved changes.");
        setError("");
    }
    function save() {
        try {
            localStorage.setItem(completeDraftKey, JSON.stringify(readCompleteDraft(draft)));
            setMessage("Draft saved in this browser only. Nothing was sent to Meta.");
            setError("");
        }
        catch (issue) {
            console.error("Planning notes save failed", { type: issue instanceof Error ? issue.name : "Unknown" });
            setError("Could not save this draft. Check browser storage and try again.");
        }
    }
    const issues = draftIssues(draft);
    return <section className="card audience-section">
    <p className="eyebrow">FULL CAMPAIGN / PLANNING ONLY</p><h2>Prepare campaign details</h2>
    <p className="notice"><strong>Draft only:</strong> This form saves notes and does not create objects or upload media. The separate paused-creation form supports existing Meta creatives only and does not automatically use this draft.</p>
    <DraftRecovery storageKey="poshakh-planning-notes-recovery-v1" account={draft.account} value={draft} validate={readCompleteDraft} paused={!ready} onResume={loaded => { setDraft(loaded); setError(""); setMessage("Planning notes resumed locally; explicit Save was not overwritten."); }}/>
    <div className="planner-fields">
      <label>Account<select value={draft.account} onChange={event => setDraft(current => ({ ...current, account: event.target.value, creativeId: "" }))}>
        <option value="3802939053359868">Account ending 9868</option><option value="1556543769812764">Account ending 2764</option>
      </select></label>
      <label>Campaign name<input maxLength={200} value={draft.campaign} onChange={event => update("campaign", event.target.value)}/></label>
      <label>Ad-set name<input maxLength={200} value={draft.adset} onChange={event => update("adset", event.target.value)}/></label>
      <label>Daily budget (INR)<input type="number" min="0.01" step="0.01" value={draft.budget} onChange={event => update("budget", event.target.value)}/></label>
      <label>Start (device local time)<input type="datetime-local" value={draft.start} onChange={event => update("start", event.target.value)}/></label>
      <label>End (device local time)<input type="datetime-local" value={draft.end} onChange={event => update("end", event.target.value)}/></label>
      <label>Audience approach<select value={draft.audience} onChange={event => update("audience", event.target.value === "advantage" ? "advantage" : "manual")}><option value="manual">Manual audience</option><option value="advantage">Explore Advantage+ audience</option></select></label>
      <label>Country code<input maxLength={2} value={draft.country} onChange={event => update("country", event.target.value.toUpperCase())}/></label>
      <label>Minimum age<input type="number" min="18" max="65" value={draft.minAge} onChange={event => update("minAge", event.target.value)}/></label>
      <label>Maximum age<input type="number" min="18" max="65" value={draft.maxAge} onChange={event => update("maxAge", event.target.value)}/></label>
      <label>Gender<select value={draft.gender} onChange={event => update("gender", event.target.value === "women" ? "women" : event.target.value === "men" ? "men" : "all")}><option value="all">All</option><option value="women">Women</option><option value="men">Men</option></select></label>
      <label>Creative source<select value={draft.creative} onChange={event => update("creative", event.target.value === "new" ? "new" : "existing")}><option value="existing">Existing Meta creative</option><option value="new">New image or video</option></select></label>
    </div>
    {draft.creative === "existing" ? <>
      <CreativeLibrary key={`notes-library-${draft.account}`} account={draft.account} selected={draft.creativeId} disabled={false} onSelect={id => update("creativeId", id)}/>
      <details className="advanced-details"><summary>Advanced: enter a known creative ID</summary><label>Existing Meta creative ID<input inputMode="numeric" value={draft.creativeId} onChange={event => update("creativeId", event.target.value)}/></label></details>
    </>
            : <div className="planner-notes">
        <details><summary>Find a storefront product for these notes</summary><StorefrontBrowser onSelect={product => update("productUrl", storefrontProductUrl(product.handle))}/></details>
        <label>Product URL<input type="url" value={draft.productUrl} onChange={event => update("productUrl", event.target.value)}/></label>
        <label>Ad copy<textarea maxLength={5000} value={draft.copy} onChange={event => update("copy", event.target.value)}/></label>
        <label>Headline<input maxLength={5000} value={draft.headline} onChange={event => update("headline", event.target.value)}/></label>
        <label>Image or video notes<textarea maxLength={5000} value={draft.mediaNotes} onChange={event => update("mediaNotes", event.target.value)}/></label>
        <p className="fine">This saves notes only; no file is selected or uploaded.</p></div>}
    <p className="fine">Advantage+ settings are not yet validated against Meta. Age and gender may be suggestions rather than hard restrictions depending on Meta settings. Daily budgets are not total spending caps. Do not put credentials or customer information in this draft.</p>
    <button type="button" disabled={!ready} onClick={save}>Save full draft on this device</button>
    <details className="advanced-details"><summary>Review these planning notes</summary>
      <ChangeReview planning title="Planning notes - not a creation approval" rows={[
            { label: "Account", value: `Account ending ${draft.account.slice(-4)} (ID ${draft.account})` },
            { label: "Objects", value: `${draft.campaign || "Campaign name needed"} / ${draft.adset || "Ad-set name needed"}` },
            { label: "Audience", value: `${draft.country} / ${draft.minAge}-${draft.maxAge} / ${draft.gender} / ${draft.audience}. Not verified against Meta.` },
            { label: "Creative", value: draft.creative === "existing" ? `Existing creative ID ${draft.creativeId || "needed"}; inspect details before actual creation.` : "New-media notes only. Uploads are unavailable." },
            { label: "Budget & dates", value: `INR ${draft.budget || "budget needed"}/day / ${draft.start || "start needed"} to ${draft.end || "end needed"} (device local time, not converted for submission)` },
            { label: "Exact change", value: "Save browser-local notes only. No network submission or live objects." }
        ]} consequence="Saving does not create, activate or spend. This draft is not automatically imported into the separate paused-creation workflow."/>
    </details>
    {message && <p role="status" className="fine">{message}</p>}{error && <p role="alert" className="error">{error}</p>}
    {issues.length > 0 ? <details><summary>Draft needs {issues.length} item(s) before review</summary><ul>{issues.map(issue => <li key={issue}>{issue}</li>)}</ul></details>
            : <p className="fine">Draft fields are filled. Meta eligibility and actual creation are not yet verified.</p>}
  </section>;
}
