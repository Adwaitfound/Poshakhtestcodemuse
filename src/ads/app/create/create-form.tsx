"use client";
import { useActionState } from "@/ads/use-action-state";
import { useState } from "react";
import { readShellDraft } from "../../lib/shell-draft";
import ChangeReview from "../change-review";
import DraftRecovery from "../draft-recovery";
import { createCampaign,type CreateState } from "./actions";
const initial: CreateState = { status: "idle", message: "" };
export default function CreateForm({ enabled }: {
    enabled: boolean;
}) {
    const [account, setAccount] = useState("3802939053359868");
    const [name, setName] = useState("");
    const [review, setReview] = useState(false);
    const [requestId, setRequestId] = useState("");
    const [state, action, pending] = useActionState(createCampaign, initial);
    const locked = state.status === "uncertain" || state.status === "created";
    return <div className="card">
    {!enabled && <p className="notice">Creation is currently disabled. A write-capable Meta connection and shared approval database must be configured before creation can be enabled.</p>}
    <DraftRecovery storageKey="poshakh-shell-recovery-v1" account={account} value={{ account, name }} validate={readShellDraft} paused={review || locked || pending} onResume={draft => { setAccount(draft.account); setName(draft.name); setReview(false); setRequestId(""); }}/>
    <label>Ad account<select value={account} disabled={review || locked} onChange={event => setAccount(event.target.value)}>
      <option value="3802939053359868">Account ending 9868</option><option value="1556543769812764">Account ending 2764</option>
    </select></label>
    <label>Campaign name<input maxLength={200} value={name} disabled={review || locked} onChange={event => setName(event.target.value)}/></label>
    {!review && !locked && <button type="button" disabled={!name.trim() || !enabled} onClick={() => { setRequestId(crypto.randomUUID()); setReview(true); }}>Review campaign</button>}
    {review && !locked && <form action={action}>
      <ChangeReview title="Create a paused campaign shell" rows={[
                { label: "Account", value: `Account ending ${account.slice(-4)} (ID ${account})` },
                { label: "Campaign", value: name.trim() },
                { label: "Exact change", value: "Create one Sales campaign as PAUSED, no special ad category." },
                { label: "Audience & creatives", value: "None. No ad set, audience, media or ad is created." },
                { label: "Budget & dates", value: "None configured by this shell action." }
            ]} consequence="Only a paused container appears in Ads Manager. It cannot deliver without further setup. No activation or spending is approved."/>
      <input type="hidden" name="account" value={account}/><input type="hidden" name="name" value={name}/><input type="hidden" name="requestId" value={requestId}/>
      <label className="creation-confirm"><input type="checkbox" name="confirm" value="yes" required/><span>I approve creating this paused campaign shell in the selected account.</span></label>
      <button type="submit" disabled={pending}>{pending ? "Creating…" : "Create paused campaign"}</button>{" "}
      <button type="button" className="secondary" disabled={pending} onClick={() => setReview(false)}>Edit</button>
    </form>}
    {state.message && <p className={state.status === "created" ? "notice" : "error"} role={state.status === "created" ? "status" : "alert"}>{state.message}{state.id && <> Campaign ID: {state.id}.</>}</p>}
    {locked && <p className="fine">This request cannot be submitted again from this form. Check the result in Meta before starting a separate campaign.</p>}
  </div>;
}
