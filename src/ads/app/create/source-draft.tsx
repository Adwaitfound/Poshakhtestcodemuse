"use client";
import { useActionState } from "@/ads/use-action-state";
import type { CompleteCampaign } from "../../lib/complete-campaign";
import ChangeReview from "../change-review";
import ObjectDetails from "../object-details";
import type { CreativeSelection } from "./creative-library";
import { prepareSourceDraft,type SourceDraftState } from "./proposal-actions";
export default function SourceDraft({ account, accountName, adId, adName, creativeId, creativeName, onUse, disabled }: {
    account: string;
    accountName: string;
    adId: string;
    adName: string;
    creativeId: string;
    creativeName: string | null;
    onUse: (plan: CompleteCampaign, selection: CreativeSelection | null) => void;
    disabled: boolean;
}) {
    const [state, action, pending] = useActionState(prepareSourceDraft, { status: "idle", message: "" } satisfies SourceDraftState);
    return <section>
    <form action={action}><input type="hidden" name="account" value={account}/><input type="hidden" name="adId" value={adId}/>
      <button className="secondary" disabled={pending || disabled}>{pending ? "Verifying source…" : "Prepare a paused test draft from this ad"}</button></form>
    {state.message && <p className={state.status === "error" ? "error" : "fine"} role={state.status === "error" ? "alert" : "status"}>{state.message}</p>}
    {state.status === "ready" && state.plan && <>
      <p>Source ad: <strong>{adName}</strong>. One existing-creative ad, not all shortlisted products.</p>
      <p>Account: {accountName} (ending {state.plan.account.slice(-4)}). Creative: {state.plan.creativeId === creativeId
                ? creativeName || "Unnamed creative" : "Source creative changed; load its details for review"}. Domain: {state.plan.conversionDomain}.</p>
      <ObjectDetails account={state.plan.account} ad={adId} creative={state.plan.creativeId} pixel={state.plan.pixelId}/>
      <ChangeReview planning title="Review this proposed local setup" rows={[
                { label: "Account", value: `${accountName} (ID ${state.plan.account})` },
                { label: "Creative", value: `${state.plan.creativeId === creativeId ? creativeName || "Unnamed creative" : "Source creative changed; inspect details before approval"} (ID ${state.plan.creativeId}). One existing-creative ad only.` },
                { label: "Audience", value: "India, ages 18-65+, all genders, manual broad targeting, no value rules." },
                { label: "Tracking", value: `Pixel ID ${state.plan.pixelId} / ${state.plan.conversionDomain}. Tracking correctness is not certified.` },
                { label: "Budget & dates", value: `Proposed INR 5,000/day, ${state.plan.start} to ${state.plan.end} (India time), seven days: INR 35,000 nominal total, not a cap.` },
                { label: "Exact change", value: "Replace the local paused-draft form with this proposed setup. No objects are created or activated." }
            ]} consequence="Using this draft fills a form only. Review its complete assets/settings and approve creation separately; activation and spending require another approval."/>
      <p className="fine">This reuses the existing creative, not the original ad set or its delivery history. It does not create new media or guarantee better sales. A new ad set starts learning separately. Product scope and full creative details still need review.</p>
      <button type="button" className="secondary" disabled={disabled || pending} onClick={() => {
                if (state.plan)
                    onUse(state.plan, state.plan.creativeId === creativeId
                        ? { account, id: creativeId, name: creativeName || "Unnamed creative" } : null);
            }}>Replace the local paused draft with this proposed setup</button>
    </>}
  </section>;
}
