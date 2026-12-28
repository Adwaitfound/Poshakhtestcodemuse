"use client";
import { useActionState } from "@/ads/use-action-state";
import { compareAccounts,type SuggestionState } from "./suggestion-actions";
export default function AccountSuggestion({ disabled, onUse }: {
    disabled: boolean;
    onUse: (account: string) => void;
}) {
    const [state, action, pending] = useActionState(compareAccounts, { status: "idle" } satisfies SuggestionState);
    return <section className="creative-library">
    <h3>Suggest an account for your ₹5,000/day test</h3>
    <p>Compare accounts 9868 and 2764 using their last 30 completed days of Meta website-purchase reporting.</p>
    <form action={action}><button type="submit" className="secondary" disabled={pending || disabled}>{pending ? "Comparing…" : "Compare accounts"}</button></form>
    {state.status === "error" && <p className="error" role="alert">{state.message}</p>}
    {state.status === "ready" && <div>
      <p className="fine">{state.suggestion.period.since} to {state.suggestion.period.until} · 7-day click / 1-day view · impression date</p>
      <ul>{state.suggestion.accounts.map(account => <li key={account.id}>Account ending {account.id.slice(-4)}: ₹{account.spend.toLocaleString("en-IN")} spent · {account.purchases} reported purchases · {account.roas === null ? "ROAS unavailable" : `${account.roas.toFixed(2)}× ROAS`}</li>)}</ul>
      <p>{state.suggestion.candidateId ? `Screened candidate: account ending ${state.suggestion.candidateId.slice(-4)}.` : "No account selected."} {state.suggestion.reason}</p>
      <p className="fine">Purchase tracking is unverified. Historical ROAS is not profit or a prediction; products, creative, audience and attribution may differ. This does not verify Shopify products or choose placements.</p>
      {state.suggestion.candidateId && <button type="button" className="secondary" disabled={disabled} onClick={() => onUse(state.suggestion.candidateId!)}>Use candidate and ₹5,000/day in draft</button>}
    </div>}
  </section>;
}
