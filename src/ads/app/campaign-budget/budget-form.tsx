"use client";
import { useActionState } from "@/ads/use-action-state";
import { useState } from "react";
import { formatPaise,rupeesToPaise,type BudgetSnapshot } from "../../lib/campaign-budget";
import ChangeReview from "../change-review";
import { updateCampaignBudget,type BudgetState } from "./actions";
const initial: BudgetState = { status: "idle", message: "" };
export default function BudgetForm({ snapshot, enabled }: {
    snapshot: BudgetSnapshot;
    enabled: boolean;
}) {
    const [budget, setBudget] = useState(""), [review, setReview] = useState(false), [id, setId] = useState("");
    const [state, action, pending] = useActionState(updateCampaignBudget, initial);
    const locked = state.status === "verified" || state.status === "uncertain";
    let error = "";
    try {
        if (budget) {
            const next = rupeesToPaise(budget);
            if (next === snapshot.dailyBudget)
                error = "Enter a different budget.";
        }
    }
    catch (issue) {
        error = issue instanceof Error ? issue.message : "Invalid budget.";
    }
    return <section className="card">
    <h2>{snapshot.name}</h2><p>Campaign {snapshot.id} · Account ending {snapshot.account.slice(-4)} · Status {snapshot.status}</p>
    {snapshot.dailyBudget === null ? <p className="notice">No campaign-level daily budget was returned. This control cannot edit ad-set budgets or lifetime budgets.</p> : <>
      <p>Current campaign daily budget: <strong>₹{formatPaise(snapshot.dailyBudget)}</strong>.</p>
      <p>Meta can spend more than the daily amount on a particular day. A daily budget is not a total spending cap. Changes to an active campaign can affect spending immediately.</p>
      {!enabled && <p className="notice">Campaign budget edits are disabled in local configuration.</p>}
      <label>New daily budget (INR)<input type="number" min="0.01" step="0.01" value={budget} disabled={review || locked} onChange={event => setBudget(event.target.value)}/></label>
      {error && <p className="error">{error}</p>}
      {!review && !locked && <button type="button" disabled={!enabled || !budget || !!error || !["ACTIVE", "PAUSED"].includes(snapshot.status)} onClick={() => { setId(crypto.randomUUID()); setReview(true); }}>Review budget change</button>}
      {review && !locked && <form action={action}>
        <ChangeReview title="Change campaign daily budget" rows={[
                    { label: "Account", value: `Account ending ${snapshot.account.slice(-4)} (ID ${snapshot.account})` },
                    { label: "Campaign", value: `${snapshot.name} (ID ${snapshot.id})` },
                    { label: "Exact change", value: `INR ${formatPaise(snapshot.dailyBudget)} → INR ${formatPaise(rupeesToPaise(budget))} per day at campaign level` },
                    { label: "Status", value: `${snapshot.status}; unchanged by this action` },
                    { label: "Audience & creatives", value: "No audience or creative update is sent." },
                    { label: "Dates", value: "No schedule update is sent. Dates are not loaded by this review; verify the current schedule in Ads Manager." }
                ]} consequence={snapshot.status === "ACTIVE"
                    ? "The active campaign's spending allowance changes immediately. Meta may spend above the daily amount; this is not a total cap or a sales forecast."
                    : "The budget changes but the campaign stays paused. Spending is possible if it is later activated elsewhere; the daily amount is not a total cap."}/>
        <input type="hidden" name="account" value={snapshot.account}/><input type="hidden" name="id" value={snapshot.id}/>
        <input type="hidden" name="name" value={snapshot.name}/><input type="hidden" name="status" value={snapshot.status}/>
        <input type="hidden" name="oldBudget" value={snapshot.dailyBudget}/><input type="hidden" name="newBudget" value={budget}/><input type="hidden" name="requestId" value={id}/>
        <label className="creation-confirm"><input type="checkbox" name="confirm" value="yes" required/><span>I approve this exact campaign daily budget change.</span></label>
        <button type="submit" disabled={pending}>{pending ? "Updating…" : "Apply approved budget"}</button>{" "}
        <button type="button" className="secondary" disabled={pending} onClick={() => setReview(false)}>Edit</button>
      </form>}
    </>}
    {state.message && <p className={state.status === "verified" ? "notice" : "error"} role={state.status === "verified" ? "status" : "alert"}>{state.message}</p>}
  </section>;
}
