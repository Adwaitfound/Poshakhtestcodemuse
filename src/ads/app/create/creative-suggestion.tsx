"use client";
import { useActionState } from "@/ads/use-action-state";
import MetaPreview from "../explorer/meta-preview";
import { compareCreatives,type CreativeSuggestionState } from "./suggestion-actions";
export default function CreativeSuggestion({ account, disabled, onUse }: {
    account: string;
    disabled: boolean;
    onUse: (creativeId: string, name: string) => void;
}) {
    const [state, action, pending] = useActionState(compareCreatives, { status: "idle" } satisfies CreativeSuggestionState);
    const suggestion = state.status === "ready" && state.suggestion.account === account ? state.suggestion : null;
    return <section className="creative-library">
    <h3>Find a creative candidate</h3>
    <p>Screen sales ads in account ending {account.slice(-4)} using the last 30 completed days of Meta reports.</p>
    <form action={action}><input type="hidden" name="account" value={account}/>
      <button className="secondary" disabled={pending || disabled}>{pending ? "Checking ad performance…" : "Find candidate"}</button></form>
    {state.status === "error" && <p className="error" role="alert">{state.message}</p>}
    {suggestion && <div>
      <p className="fine">{suggestion.period.since} to {suggestion.period.until} · 7-day click / 1-day view · impression date</p>
      {suggestion.candidate ? <>
        <p><strong>{suggestion.candidate.creativeName || "Unnamed creative"}</strong> · Creative ID {suggestion.candidate.creativeId}</p>
        <p>Source ad: {suggestion.candidate.adName} (Ad ID {suggestion.candidate.adId}) · Campaign: {suggestion.candidate.campaignName}</p>
        <p>₹{suggestion.candidate.spend.toLocaleString("en-IN")} spent · {suggestion.candidate.purchases} reported purchases · {suggestion.candidate.roas.toFixed(2)}× reported ROAS</p>
        <MetaPreview key={`${account}-${suggestion.candidate.creativeId}`} account={account} creativeId={suggestion.candidate.creativeId}/>
        <button type="button" className="secondary" disabled={disabled} onClick={() => {
                    if (suggestion.candidate)
                        onUse(suggestion.candidate.creativeId, suggestion.candidate.creativeName || "Unnamed creative");
                }}>Use candidate in draft</button>
      </> : <p>No eligible candidate met the screening rule in this period. Browse creatives manually or check Meta reporting.</p>}
      <p className="fine">Screening chooses the highest historical ad-level ROAS among eligible sales ads with at least five reported purchases and positive purchase value. This arbitrary threshold is not statistical proof. Tracking is unverified; creative, audience and placement effects cannot be separated. This does not verify destination, product coverage or future results. Review the creative before creating anything.</p>
    </div>}
  </section>;
}
