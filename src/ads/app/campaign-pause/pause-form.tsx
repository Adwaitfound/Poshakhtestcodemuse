"use client";
import { useActionState } from "@/ads/use-action-state";
import { useState } from "react";
import type { PauseSnapshot } from "../../lib/campaign-pause";
import ChangeReview from "../change-review";
import { pauseCampaign,type PauseState } from "./actions";
const initial: PauseState = { status: "idle", message: "" };
export default function PauseForm({ snapshot, enabled }: {
    snapshot: PauseSnapshot;
    enabled: boolean;
}) {
    const [requestId, setRequestId] = useState("");
    const [state, action, pending] = useActionState(pauseCampaign, initial);
    const eligible = snapshot.status === "ACTIVE" && snapshot.effectiveStatus === "ACTIVE";
    const locked = state.status === "paused" || state.status === "uncertain";
    return <section className="card">
    <ChangeReview title="Pause this campaign" rows={[
            { label: "Account", value: `Account ending ${snapshot.account.slice(-4)} (ID ${snapshot.account})` },
            { label: "Campaign", value: `${snapshot.name} (ID ${snapshot.id})` },
            { label: "Exact change", value: `Configured status ${snapshot.status} → PAUSED; current effective status ${snapshot.effectiveStatus}` },
            { label: "Audience & creatives", value: "No edits or deletions. Campaign pause prevents delivery of its child ad sets and ads." },
            { label: "Budget & dates", value: "No budget or schedule update is sent. Their current values are not loaded by this review." }
        ]} consequence="Campaign delivery stops, but delivery and billing can lag. This does not erase incurred charges. Verify the result in Ads Manager; reactivation is not available here."/>
    {!enabled && <p className="notice">Pause control is disabled. A local write connection and persistent ledger must be configured.</p>}
    {!eligible && <p className="notice">Only a campaign currently active in Meta can be reviewed for pausing here.</p>}
    {!requestId && !locked && <button type="button" disabled={!enabled || !eligible} onClick={() => setRequestId(crypto.randomUUID())}>Confirm I want to review this pause</button>}
    {!!requestId && !locked && <form action={action}>
      <input type="hidden" name="account" value={snapshot.account}/><input type="hidden" name="id" value={snapshot.id}/>
      <input type="hidden" name="name" value={snapshot.name}/><input type="hidden" name="requestId" value={requestId}/>
      <label className="creation-confirm"><input type="checkbox" name="confirm" value="yes" required/><span>I approve pausing this named campaign in this account.</span></label>
      <button type="submit" disabled={pending}>{pending ? "Submitting…" : "Pause this campaign"}</button>
    </form>}
    {state.message && <p className={state.status === "paused" ? "notice" : "error"} role={state.status === "paused" ? "status" : "alert"}>{state.message}</p>}
  </section>;
}
