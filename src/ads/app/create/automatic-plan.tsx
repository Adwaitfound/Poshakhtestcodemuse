"use client";
import { useActionState } from "@/ads/use-action-state";
import MetaPreview from "../explorer/meta-preview";
import ObjectDetails from "../object-details";
import { prepareAutomaticPlan,type AutomaticPlanState } from "./automatic-plan-actions";
export default function AutomaticPlan() {
    const [state, action, pending] = useActionState(prepareAutomaticPlan, { status: "idle" } satisfies AutomaticPlanState);
    const plan = state.status === "ready" ? state.plan : null;
    const account = plan?.accounts.status === "ready" ? plan.accounts.value : null;
    const creative = plan?.creative.status === "ready" ? plan.creative.value : null;
    return <section className="card audience-section" aria-label="Automatic campaign plan">
    <p className="eyebrow">AUTOMATIC PLAN / READ ONLY</p>
    <h2>Plan my ₹5,000/day product campaign</h2>
    <p>One check compares both approved accounts, screens a creative in the selected account and checks your storefront against owned Meta catalogs and matching product sets. No Meta changes are made.</p>
    <form action={action}><button disabled={pending}>{pending ? "Checking Meta and your storefront…" : "Build automatic plan"}</button></form>
    {pending && <p role="status">Gathering complete reports. This can take some time; no ads are being created.</p>}
    {plan && !pending && <div aria-live="polite">
      <h3>Proposed goal and budget</h3>
      <p>Promote all available storefront products in India with a proposed total test budget of ₹5,000/day. A daily budget is not a strict total spending cap.</p>
      <h3>1. Account</h3>
      {plan.accounts.status === "error" ? <p className="error" role="alert">Account comparison failed: {plan.accounts.message}</p> : account && <>
        <p>{account.candidateId ? `Candidate: account ending ${account.candidateId.slice(-4)}.` : "No account selected."} {account.reason}</p>
        <p className="fine">{account.period.since} to {account.period.until} · 7-day click / 1-day view · impression date</p>
        <ul>{account.accounts.map(item => <li key={item.id}>Account ending {item.id.slice(-4)}: ₹{item.spend.toLocaleString("en-IN")} spent · {item.purchases} reported purchases · {item.roas === null ? "ROAS unavailable" : `${item.roas.toFixed(2)}× reported ROAS`}</li>)}</ul>
      </>}
      <h3>2. Creative</h3>
      {plan.creative.status !== "ready" ? <p className={plan.creative.status === "error" ? "error" : "fine"}>{plan.creative.message}</p> :
                creative?.candidate ? <>
          <p>Candidate: <strong>{creative.candidate.creativeName || "Unnamed creative"}</strong> · {creative.candidate.purchases} reported purchases · {creative.candidate.roas.toFixed(2)}× reported ROAS. Source: {creative.candidate.adName}.</p>
          <MetaPreview account={creative.account} creativeId={creative.candidate.creativeId}/>
          <p className="fine">This existing creative is a performance-screening candidate only; it has not been shown to cover all products.</p>
        </> : <p>No creative met the screening rule in the selected account.</p>}
      <h3>3. Product catalog</h3>
      {plan.catalog.status === "error" ? <p className="error" role="alert">Catalog comparison failed: {plan.catalog.message}</p> : <>
        <p>{plan.catalog.value.availableCount} of {plan.catalog.value.storefrontCount} storefront products report an available variant.</p>
        {plan.fullMatchCatalogs.length ? <><p>Owned catalogs with a matching in-stock item for each available product:</p>
          <ul>{plan.fullMatchCatalogs.map(catalog => <li key={catalog.id}>{catalog.name} · Meta omitted error details for {catalog.unknownErrorItems} items<ObjectDetails catalog={catalog.id}/></li>)}</ul></>
                    : <p>No owned catalog was found with a matching in-stock item for every available product.</p>}
        {plan.productSets.map(({ catalogId, result }) => <section key={catalogId}>
          {result.status === "error" ? <p className="error" role="alert">Product-set check for catalog {catalogId} failed: {result.message}</p> : <>
            <p>Product sets in {result.value.catalog.name}: {result.value.totalSets} returned; {result.value.excludedSets} had fewer items than the {result.value.availableCount} available storefront products and were not examined. The remaining {result.value.sets.length} sets were compared.</p>
            {result.value.sets.map(set => <div key={set.id}><p>{set.name} · {set.matchingProducts}/{result.value.availableCount} product links match · {set.inStockProducts} have an in-stock item · {set.unknownErrorItems} items missing error details</p><ObjectDetails catalog={catalogId} productSet={set.id}/></div>)}
            <p className="fine">A set can also include other products; matching does not establish exact membership, variant accuracy, account access or approval.</p>
          </>}
        </section>)}
        <p className="fine">Matches use product links, not variants. This does not establish account access, product approval, market availability or delivery eligibility; shared catalogs are not checked.</p>
      </>}
      <h3>4. Launch readiness: blocked</h3>
      <p>This app cannot yet create a catalog campaign covering all products or activate it. Pixel, schedule, catalog access and product eligibility still need verification. The plan does not populate or overwrite the separate single-creative form.</p>
      <p className="fine">Reported purchases and ROAS rely on unverified tracking. Historical performance does not guarantee future results or profit. Account and creative thresholds are screening heuristics, not proof.</p>
    </div>}
  </section>;
}
