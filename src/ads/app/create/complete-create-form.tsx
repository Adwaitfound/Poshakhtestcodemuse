"use client";
import { useActionState } from "@/ads/use-action-state";
import { useState } from "react";
import { readCampaignFormDraft } from "../../lib/campaign-form-draft";
import { validateCompleteCampaign,type CompleteCampaign } from "../../lib/complete-campaign";
import DraftRecovery from "../draft-recovery";
import GuidedSteps from "../guided-steps";
import ObjectDetails from "../object-details";
import AccountSuggestion from "./account-suggestion";
import CampaignProposal from "./campaign-proposal";
import { createCompleteCampaign,type CompleteState } from "./complete-actions";
import CreativeLibrary,{ type CreativeSelection } from "./creative-library";
import CreativeReviewForm from "./creative-review-form";
import CreativeSuggestion from "./creative-suggestion";
import PixelPicker from "./pixel-picker";
const initial: CompleteState = { status: "idle", message: "" };
const empty: CompleteCampaign = {
    requestId: "", account: "3802939053359868", campaign: "", adset: "", ad: "", budget: "",
    start: "", end: "", pixelId: "", creativeId: "", conversionDomain: "", audience: "manual",
    country: "IN", minAge: 18, maxAge: 65, gender: "all"
};
function apiTime(value: string) { return value ? `${value}:00+05:30` : ""; }
export default function CompleteCreateForm({ enabled }: {
    enabled: boolean;
}) {
    const [values, setValues] = useState(empty), [review, setReview] = useState(false);
    const [selection, setSelection] = useState<CreativeSelection | null>(null);
    const [state, action, pending] = useActionState(createCompleteCampaign, initial);
    const locked = state.status === "created" || state.status === "uncertain";
    const creativeName = selection?.account === values.account && selection.id === values.creativeId ? selection.name : null;
    function chooseCreative(id: string, name: string) {
        update("creativeId", id);
        setSelection({ account: values.account, id, name });
    }
    function update<K extends keyof CompleteCampaign>(key: K, value: CompleteCampaign[K]) { setValues(current => ({ ...current, [key]: value })); }
    const prepared = { ...values, start: apiTime(values.start), end: apiTime(values.end) };
    let issue = "";
    try {
        validateCompleteCampaign({ ...prepared, requestId: values.requestId || "7b6e97a7-6aa6-4f8d-81ab-2966072e55dc" });
    }
    catch (error) {
        issue = error instanceof Error ? error.message : "Invalid campaign settings.";
    }
    return <section className="card audience-section"><p className="eyebrow">PAUSED CREATION / EXISTING CREATIVE</p><h2>Full campaign setup</h2>
    <p>This creates three objects as PAUSED using an existing creative in the selected account. Meta can reject a step; earlier objects may remain. New image/video uploads and activation are not available in this flow.</p>
    {!enabled && <p className="notice"><strong>Not ready to submit.</strong> Full creation is disabled while recovery and real Meta behavior are still being verified. You can inspect the fields, but the app cannot create this campaign yet.</p>}
    {state.message && <p className={state.status === "created" ? "notice" : "error"} role={state.status === "created" ? "status" : "alert"}>{state.message}</p>}
    <DraftRecovery storageKey="poshakh-campaign-form-recovery-v1" account={values.account} value={{ ...values, requestId: "" }} validate={readCampaignFormDraft} paused={review || locked || pending} onResume={draft => { setValues(draft); setSelection(null); setReview(false); }}/>
    <GuidedSteps label="Full campaign form steps" steps={[
            { title: "Budget & names", description: "Choose an account, name your objects and enter budget and dates. No objects are created yet.", content: <>
    <details className="advanced-details"><summary>Optional: use an evidence-based proposal</summary>
      <CampaignProposal disabled={review || locked || pending} onUse={(plan, selected) => {
                        setValues({ ...plan, requestId: "", start: plan.start.slice(0, 16), end: plan.end.slice(0, 16) });
                        setSelection(selected);
                    }}/>
    </details>
    <details className="advanced-details"><summary>Optional: compare accounts before choosing</summary>
    <AccountSuggestion disabled={review || locked} onUse={account => setValues(current => ({
                        ...current, account, budget: "5000", creativeId: "", pixelId: ""
                    }))}/>
    </details>
    <div className="planner-fields">
      <label>Account<select disabled={review || locked} value={values.account} onChange={e => setValues(current => ({ ...current, account: e.target.value, creativeId: "", pixelId: "" }))}><option value="3802939053359868">Account ending 9868</option><option value="1556543769812764">Account ending 2764</option></select></label>
      <label>Campaign name<input maxLength={200} disabled={review || locked} value={values.campaign} onChange={e => update("campaign", e.target.value)}/></label>
      <label>Ad-set name<input maxLength={200} disabled={review || locked} value={values.adset} onChange={e => update("adset", e.target.value)}/></label>
      <label>Ad name<input maxLength={200} disabled={review || locked} value={values.ad} onChange={e => update("ad", e.target.value)}/></label>
      <label>Ad-set daily budget (INR)<input type="number" min="0.01" step="0.01" disabled={review || locked} value={values.budget} onChange={e => update("budget", e.target.value)}/></label>
      <label>Start (India time)<input type="datetime-local" disabled={review || locked} value={values.start} onChange={e => update("start", e.target.value)}/></label>
      <label>End (India time)<input type="datetime-local" disabled={review || locked} value={values.end} onChange={e => update("end", e.target.value)}/></label>
    </div>
    </> },
            { title: "Audience", description: "Choose adult demographics. India and website Purchase are fixed in this flow; Advantage+ suggestions can expand.", content: <div className="planner-fields">
      <label>Audience<select disabled={review || locked} value={values.audience} onChange={e => update("audience", e.target.value === "advantage" ? "advantage" : "manual")}><option value="manual">Manual audience</option><option value="advantage">Advantage+ audience</option></select></label>
      <label>Minimum age<input type="number" min="18" max="65" disabled={review || locked} value={values.minAge} onChange={e => update("minAge", Number(e.target.value))}/></label>
      <label>Maximum age<input type="number" min="18" max="65" disabled={review || locked} value={values.maxAge} onChange={e => update("maxAge", Number(e.target.value))}/></label>
      <label>Gender<select disabled={review || locked} value={values.gender} onChange={e => update("gender", e.target.value === "women" ? "women" : e.target.value === "men" ? "men" : "all")}><option value="all">All</option><option value="women">Women</option><option value="men">Men</option></select></label>
    </div>
            },
            { title: "Creative & pixel", description: "Choose a creative and website pixel from this account, then confirm your domain.", content: <>
    <PixelPicker key={`pixels-${values.account}`} account={values.account} selected={values.pixelId} disabled={review || locked || pending} onSelect={id => update("pixelId", id)}/>
    <details className="advanced-details"><summary>Advanced: enter a known pixel ID</summary>
      <label>Pixel ID<input inputMode="numeric" disabled={review || locked || pending} value={values.pixelId} onChange={e => update("pixelId", e.target.value)}/></label>
      <p className="fine">Use only a pixel assigned to this ad account. Server preflight still checks access; manual entry is not verification.</p>
    </details>
    <div className="planner-fields">
      <label>Conversion domain (no https or path)<input disabled={review || locked} value={values.conversionDomain} onChange={e => update("conversionDomain", e.target.value.toLowerCase())}/></label>
    </div>
    {values.creativeId && <><p>Selected creative: <strong>{creativeName || "Name not loaded; load details before approval"}</strong></p><ObjectDetails account={values.account} creative={values.creativeId}/></>}
    <details className="advanced-details"><summary>Advanced: enter a known existing creative ID</summary>
      <label>Existing creative ID<input inputMode="numeric" disabled={review || locked} value={values.creativeId} onChange={e => update("creativeId", e.target.value)}/></label>
    </details>
    <details className="advanced-details"><summary>Optional: look for a historically performing creative</summary>
    <CreativeSuggestion key={`suggestion-${values.account}`} account={values.account} disabled={review || locked} onUse={chooseCreative}/>
    </details>
    <CreativeLibrary key={`library-${values.account}`} account={values.account} selected={values.creativeId} disabled={review || locked} onSelect={chooseCreative}/>
    </> },
            { title: "Review paused setup", description: "Check every detail and the creative. Submission stays disabled unless its safety gate is enabled.", content: <>
    <p className="fine">India only; website purchase optimisation; impression billing; no special ad category. Advantage+ can expand suggested demographics. Daily budgets are not total caps. Existing creative eligibility and delivery are not guaranteed.</p>
    {issue && <p className="error" role="alert">{issue} Go back to the relevant step to finish your settings.</p>}
    {!review && !locked && <button type="button" disabled={!!issue} onClick={() => { update("requestId", crypto.randomUUID()); setReview(true); }}>Review full paused campaign</button>}
    {review && !locked && <CreativeReviewForm key={values.requestId} plan={prepared} creativeName={creativeName} submitAction={action} pending={pending} disabled={!!issue || !enabled} onEdit={() => setReview(false)}/>}
    {state.ids && <p className="fine">IDs returned by Meta: {Object.entries(state.ids).map(([key, id]) => `${key}: ${id}`).join(" · ") || "none"}</p>}
    </> }
        ]}/>
  </section>;
}
