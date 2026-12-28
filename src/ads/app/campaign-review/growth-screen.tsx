"use client";
import { useActionState } from "@/ads/use-action-state";
import Link from "next/link";
import { buildAdConcept } from "../../lib/ad-concept";
import type { DateSelection } from "../../lib/dates";
import { dateHref } from "../../lib/dates";
import MetaPreview from "../explorer/meta-preview";
import { checkGrowth,type GrowthState } from "./growth-actions";
export default function GrowthScreen({ account, selection, budgetReviewAvailable }: {
    account: string;
    selection: DateSelection;
    budgetReviewAvailable: boolean;
}) {
    const [state, action, pending] = useActionState(checkGrowth, { status: "idle" } satisfies GrowthState);
    return <section className="card audience-section">
    <p className="eyebrow">GROWTH OPPORTUNITIES / READ ONLY</p>
    <h2>Find retargeting and scaling opportunities</h2>
    <p><Link href="/ads/test-scale">Compare recent performance and prepare test benchmarks in Test &amp; Scale →</Link></p>
    <p>Screen this account and date range for cart-heavy sales ads and active ads meeting your 3× ROAS goal. This does not create campaigns or change budgets.</p>
    <form action={action}>
      <input type="hidden" name="account" value={account}/><input type="hidden" name="range" value={selection.range}/>
      {selection.range === "custom" && selection.period && <><input type="hidden" name="since" value={selection.period.since}/><input type="hidden" name="until" value={selection.period.until}/></>}
      <button className="secondary" disabled={pending}>{pending ? "Checking ad funnel…" : "Find opportunities"}</button>
    </form>
    {state.status === "error" && <p className="error" role="alert">{state.message}</p>}
    {state.status === "ready" && <div>
      <p className="fine">{state.result.period.since} to {state.result.period.until} · {state.result.timezone} · all countries · 7-day click / 1-day view · impression date.</p>
      {!state.result.opportunities.length && <p>No ads met these screening rules. Missing metrics are not treated as zero; this does not prove there are no opportunities.</p>}
      {state.result.opportunities.map(item => {
                const concept = buildAdConcept(item);
                return <article className="analysis-finding" key={`${item.kind}-${item.adId}`}>
        <h3>{item.kind === "cart-review" ? "Investigate cart-heavy ad" : "Review a possible scaling test"}</h3>
        <p><strong>{item.adName}</strong> · {item.campaignName} · {item.carts === null ? "Add-to-cart count unavailable" : `${item.carts.toLocaleString("en-IN")} reported add-to-cart events`} · {item.purchases.toLocaleString("en-IN")} reported website purchases · {item.roas.toFixed(2)}× reported ROAS · {new Intl.NumberFormat("en-IN", { style: "currency", currency: state.result.currency }).format(item.spend)} spent.</p>
        <p>{item.kind === "cart-review"
                        ? "Screen: at least 20 reported add-to-cart events and at least five times as many cart events as purchases. Investigate checkout, tracking, product mix and audience before designing a retargeting test."
                        : "Screen: active sales ad with at least 20 reported purchases and ROAS at or above the 3× goal. Review margin, tracking, recent trend, creative and current budget before proposing an increase."}</p>
        <p><Link href={dateHref("/ads/explorer", selection, { account, campaign: item.campaignId })}>Review campaign and creative →</Link></p>
        {item.kind === "scale-review" && budgetReviewAvailable && <p><Link href={`/ads/campaign-budget?${new URLSearchParams({ account, campaign: item.campaignId })}`}>Review campaign-level daily budget →</Link></p>}
        <details><summary>Review a new-ad concept</summary>
          <h4>{concept.title}</h4>
          <p>{concept.aim} {concept.evidence}</p>
          <p><strong>Audience:</strong> {concept.audience}</p>
          <p><strong>Creative:</strong> {concept.creative}</p>
          {item.creativeId && budgetReviewAvailable && <MetaPreview key={`${account}-${item.creativeId}`} account={account} creativeId={item.creativeId}/>}
          {item.creativeId && !budgetReviewAvailable && <p className="fine">Creative preview is available only for approved creation accounts.</p>}
          <p><strong>Example copy to review:</strong> “{concept.copy}”</p>
          <p><strong>Destination:</strong> {concept.destination}</p>
          <p><strong>Before an approval is possible:</strong></p><ul>{concept.blockers.map(blocker => <li key={blocker}>{blocker}</li>)}</ul>
          <p className="fine">This is an illustrative, unsaved concept, not a complete ad or approval request. It makes no Meta changes and cannot be submitted or activated.</p>
        </details>
      </article>;
            })}
      <p className="fine">Counts are attributed events, not distinct people or a conversion funnel; purchases need not come from the same carts. Missing action types are unavailable, not zero. Ads can feature multiple products, so this cannot identify a product or eligible retargeting audience. Tracking is unverified; ROAS is not profit or proof of causation. Thresholds are heuristics, not statistical guarantees. No changes are made.</p>
    </div>}
  </section>;
}
