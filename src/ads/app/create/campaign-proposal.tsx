"use client";
import { useActionState } from "@/ads/use-action-state";
import { analyseAudience,deliveryLocations,screenDemographics } from "../../lib/audience-analysis";
import type { CompleteCampaign } from "../../lib/complete-campaign";
import MetaPreview from "../explorer/meta-preview";
import ObjectDetails from "../object-details";
import type { CreativeSelection } from "./creative-library";
import { prepareCampaignProposal,type ProposalState } from "./proposal-actions";
import SourceDraft from "./source-draft";
const money = (value: number) => new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR", maximumFractionDigits: 2 }).format(value);
export default function CampaignProposal({ onUse, disabled }: {
    onUse: (plan: CompleteCampaign, selection: CreativeSelection | null) => void;
    disabled: boolean;
}) {
    const [state, action, pending] = useActionState(prepareCampaignProposal, { status: "idle" } satisfies ProposalState);
    const proposal = state.status === "ready" ? state.proposal : null;
    return <section className="card audience-section" id="campaign-proposal">
    <p className="eyebrow">YOUR NEXT SALES TEST / EVIDENCE SUMMARY</p>
    <h2>Products, audience, creatives and videos in one proposal</h2>
    <p>Read the last 30 completed days for both approved accounts and recent Shopify demand. This gathers evidence only; it cannot yet submit or activate a campaign.</p>
    <p>To reuse the Pichwai base Page post in PoshakhINR, use the separate <a href="#poshakhinr-launch">existing-post test workflow</a>. It has its own saved review, paused creation and gated activation approval.</p>
    <form action={action}><button disabled={pending || disabled}>{pending ? "Assembling campaign evidence…" : "Build my campaign proposal"}</button></form>
    {pending && <p role="status">Reading accounts sequentially to reduce request bursts. No ads or budgets are being changed.</p>}
    {state.status === "error" && <p className="error" role="alert">{state.message}</p>}
    {proposal && !pending && <div>
      <p className="fine">{proposal.period.since} to {proposal.period.until} · Checked {proposal.checkedAt}. Meta uses account time, all countries, 7-day click / 1-day view and impression date. Shopify uses order creation dates in UTC and all channels.</p>
      <h3>Proposed campaign framework</h3>
      <p>Website sales in India · proposed total test envelope ₹5,000/day, not per account · no value-rule adjustments · account, exact ads, budget allocation and dates not yet approved. Daily budgets are not strict spending caps.</p>
      <p>{proposal.accountChoice?.candidateId ? `Screened account candidate: ending ${proposal.accountChoice.candidateId.slice(-4)}. ${proposal.accountChoice.reason}` :
                `No account selected: ${proposal.accountChoice?.reason ?? "Both approved accounts did not report successfully."}`}</p>
      <h3>Product shortlist by observed store demand</h3>
      {proposal.products.status === "error" ? <p className="error" role="alert">{proposal.products.message}</p> : <>
        <ol>{proposal.products.data.products.slice(0, 3).map(product => <li key={product.id}>
          <a href={product.url} target="_blank" rel="noopener noreferrer">{product.title} ↗</a>: {product.orders} eligible orders, {product.units} original units
        </li>)}</ol>
        {!proposal.products.data.products.length && <p>No matched available product ideas were returned.</p>}
        <p className="fine">Unique SKU matches only; {proposal.products.data.unmatchedLines} unmatched order lines. Includes refunded orders and original quantities; this is neither net sales nor ad attribution, profitability or proof the ordered variant is still in stock.</p>
      </>}
      {proposal.accounts.map(account => {
                const audience = account.audience.status === "ready" ? account.audience.data : null;
                const demographic = audience ? screenDemographics(audience.ageGender) : null;
                const ageEvidence = audience ? analyseAudience(audience.ageGender) : null;
                const locations = audience ? deliveryLocations(audience.region) : [];
                const creatives = account.creatives.status === "ready" ? account.creatives.data : [];
                const videos = creatives.filter(creative => creative.videoId !== null);
                const shortlist = [...creatives.slice(0, 3), ...videos.slice(0, 2).filter(video => !creatives.slice(0, 3).some(c => c.adId === video.adId))];
                return <article className="analysis-finding" key={account.id}>
          <h3>{account.report.status === "ready" ? account.report.data.name : "Account"} (ending {account.id.slice(-4)})</h3>
          <ObjectDetails account={account.id}/>
          {account.report.status === "error" ? <p className="error" role="alert">{account.report.message}</p> :
                        <p>{account.report.data.currency} · {account.report.data.timezone} · account status {account.report.data.status} · {account.report.data.purchases} reported purchases · {account.report.data.roas?.toFixed(2) ?? "unavailable"}× ROAS</p>}
          <h4>Age and gender</h4>
          {demographic ? <>
            <p>{demographic.candidate ? `Review candidate: ${demographic.candidate.dimensions.join(" / ")}; ${demographic.candidate.purchases} purchases, ${((demographic.candidate.value ?? 0) / demographic.candidate.spend).toFixed(2)}× reported ROAS.` : "No demographic restriction recommended from this screen."} {demographic.reason}</p>
            <p className="fine">Account-wide age/gender data is not specific to the shortlisted products or an India-only audience. It cannot prove a targeting restriction improves performance.</p>
            {ageEvidence?.status === "ready" && ageEvidence.purchaseLeader && <p>Largest reported purchase count: {ageEvidence.purchaseLeader.dimensions.join(" / ")} · {ageEvidence.purchaseLeader.purchases} purchases. Volume is not efficiency.</p>}
            {ageEvidence?.status === "ready" && ageEvidence.relativeLeader && <p>Limited-evidence efficiency signal: {ageEvidence.relativeLeader.dimensions.join(" / ")} · {ageEvidence.relativeLeader.purchases} purchases · {((ageEvidence.relativeLeader.value ?? 0) / ageEvidence.relativeLeader.spend).toFixed(2)}× reported ROAS. Not selected as a targeting restriction.</p>}
          </> : <p>{account.audience.status === "error" ? account.audience.message : "Audience data unavailable."}</p>}
          <h4>Locations</h4>
          {audience?.region.status === "error" && <p className="error">{audience.region.message}</p>}
          <p>India is the proposed geography. Meta region breakdowns do not provide supported website-purchase ROAS; spend is not evidence of the best-performing location.</p>
          {locations.length > 0 && <p className="fine">India delivery concentration only: {locations.map(row => `${row.dimensions[1]} (${money(row.spend)} spent)`).join(" · ")}</p>}
          <h4>Existing creative and video candidates</h4>
          {account.creatives.status === "error" ? <p className="error">{account.creatives.message}</p> : <>
            <p>{creatives.length} ad-level candidates passed the five-purchase screen; {videos.length} expose a video ID. These are source-ad results, not isolated creative effects.</p>
            <p className="fine">Ranked by historical ad-level purchase ROAS among eligible sales ads with at least five purchases, not every ad or proven profitability. Reusing a creative does not transfer its learning or guarantee sales; scaling requires verified tracking, break-even economics and a controlled test.</p>
            {shortlist.map(creative => <details key={creative.adId}>
              <summary>{creative.videoId ? "Video" : "Format unconfirmed"} ad: {creative.adName} · {creative.roas.toFixed(2)}× ROAS · {creative.purchases} purchases</summary>
              <p>Campaign: {creative.campaignName} · Source ad: {creative.adName}</p>
              <p>Creative: {creative.creativeName || "Unnamed creative"} · {money(creative.spend)} spent · {money(creative.spend / creative.purchases)} per reported purchase</p>
              <ObjectDetails account={account.id} ad={creative.adId} creative={creative.creativeId}/>
              <MetaPreview account={account.id} creativeId={creative.creativeId}/>
              <p className="fine">Preview and verify the actual product, destination and eligibility. No candidate has been linked to the product shortlist automatically. Actual playback may depend on Meta and your browser session.</p>
              <SourceDraft account={account.id} accountName={account.report.status === "ready" ? account.report.data.name : "Account"} adId={creative.adId} adName={creative.adName} creativeId={creative.creativeId} creativeName={creative.creativeName} onUse={onUse} disabled={disabled}/>
            </details>)}
            {!creatives.length && <p>No creative met the existing screen. Do not select a weak ad simply to complete the form.</p>}
          </>}
        </article>;
            })}
      <h3>Store demand by location</h3>
      {proposal.regions.status === "error" ? <p className="error">{proposal.regions.message}</p> : <>
        <ul>{proposal.regions.data.regions.filter(region => region.country === "IN").sort((a, b) => b.orders - a.orders || a.region.localeCompare(b.region)).slice(0, 5).map(region => <li key={`${region.country}-${region.region}`}>{region.region}: {region.orders} store orders</li>)}</ul>
        <p className="fine">All products and channels; not evidence of advertising efficiency. Includes refunded orders. {proposal.regions.data.missingLocationOrders} eligible orders have missing location data. Do not use order volume alone to exclude other regions.</p>
      </>}
      <h3>Value rules: no adjustment proposed</h3>
      <p>Historical demographic ROAS does not establish incremental customer value. Without verified margins, customer value and suitable evidence, bid multipliers would be arbitrary. No rule will be created.</p>
      <h3>Launch remains blocked</h3>
      <p>Verify purchase tracking, margins and stock; resolve missing account data; match exact creatives to products and destinations; review targeting, budget, schedule and placements. New catalog-ad creation, complete recovery and activation still require implementation and verification.</p>
      <p className="fine">This is an evidence summary, not an executable approval request. Nothing has been created or activated. Past performance does not guarantee improvement.</p>
    </div>}
  </section>;
}
