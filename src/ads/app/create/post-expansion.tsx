"use client";
import { useActionState } from "@/ads/use-action-state";
import { useState } from "react";
import ChangeReview from "../change-review";
import MetaPreview from "../explorer/meta-preview";
import { expansionAction,type ExpansionState } from "./post-launch-actions";
export default function PostExpansion({ creationEnabled, activationEnabled, recentIds }: {
    creationEnabled: boolean;
    activationEnabled: boolean;
    recentIds: string[];
}) {
    const [state, action, pending] = useActionState(expansionAction, { status: "idle", message: "" } satisfies ExpansionState);
    const [preview, setPreview] = useState<string | null>(null);
    const expansion = state.expansion, review = expansion?.review, plan = review?.candidates[0]?.plan;
    return <section className="card audience-section" id="creative-expansion">
    <p className="eyebrow">POSHAKHINR / THREE-CREATIVE TEST</p>
    <h2>Add two reviewed ads, not another campaign</h2>
    <p>Keep the original Pichwai ad and add two distinct base Page posts to its existing ad set. No campaign, ad set, budget, targeting or schedule updates are sent. Exactly three ads are supported.</p>
    <p className="fine">Suggested sources: Vanaspati Blue V3 (10 purchases, 1.56x ROAS) and Pichwai Img2 (exploratory image: INR 254.27 spent, zero purchases), 15 October-13 November 2026. The image is not a proven winner. Different products or formats do not alone prove distinct creative concepts. Inspect content before approval. Historical ad results are not predictions for reused base posts.</p>
    {!creationEnabled && <p className="notice">Paused additions are disabled. Local review remains available.</p>}
    {!activationEnabled && <p className="notice">Activation is separately disabled. No additional spending is approved by preparing a review.</p>}
    <form action={action}>
      <label>Original active launch request ID<input name="parentId" defaultValue={recentIds[0] ?? ""} required disabled={pending}/></label>
      <label>First source ad ID<input name="firstAd" defaultValue="120253643664030572" required pattern="[0-9]+" disabled={pending}/></label>
      <label>Second source ad ID<input name="secondAd" defaultValue="120253644101680572" required pattern="[0-9]+" disabled={pending}/></label>
      <p className="fine">Source account ends 9868. Both posts must be reusable with the original Page, Purchase pixel and storefront domain. Unsupported catalog/media variants are blocked. A new review replaces only an unsubmitted local expansion.</p>
      <button name="operation" value="prepare" disabled={pending}>Prepare two-ad review - no Meta writes</button>{" "}
      <button name="operation" value="load-parent" formNoValidate className="secondary" disabled={pending}>Load expansion for this launch</button>
    </form>
    {state.message && <p role={state.status === "error" ? "alert" : "status"} className={state.status === "error" ? "error" : "notice"}>{state.message}</p>}
    {expansion && review && plan && <div>
      <h3>{plan.campaign}</h3>
      <p>Expansion {review.id} - Ledger: <strong>{expansion.state}</strong></p>
      <p className="fine">The original ad remains active. Additions are created paused, then activated only after a fresh review. Meta may allocate spend unevenly and changes may affect learning. Sales and profit are not guaranteed.</p>
      <ChangeReview title="Review two paused additions" rows={[
                { label: "Account", value: `PoshakhINR (ID ${plan.account})` },
                { label: "Target", value: `Existing campaign ${plan.campaign} / ad set ${plan.adset}` },
                { label: "Exact change", value: "Create two new creatives and two PAUSED ads in the existing ad set. Keep the original ad; do not create a campaign or ad set." },
                { label: "Creatives", value: review.candidates.map(candidate => `${candidate.sourceName} / ${candidate.creativeName} / new ad ${candidate.plan.ad}`).join("; ") },
                { label: "Audience", value: `Existing India audience, ages ${plan.minAge}-${plan.maxAge === 65 ? "65+" : plan.maxAge}, all genders, no value rules. No targeting update.` },
                { label: "Budget", value: `Existing shared INR ${plan.budget}/day, not per ad. No budget update.` },
                { label: "Dates", value: `${plan.start} to ${plan.end} (India time); no schedule update.` }
            ]} consequence="New ads remain paused; the original ad may continue spending. This is not approval to activate the additions. Separate activation can change spend allocation and learning within the shared budget; it is not a strict spending cap."/>
      {expansion.problem && <p className="error" role="alert">{expansion.problem}</p>}
      {expansion.blocked && <p className="error">A request has an uncertain outcome. Automatic continuation is blocked; inspect Ads Manager and the ledger.</p>}
      {review.candidates.map((candidate, slot) => <article key={candidate.id}>
        <h4>{candidate.sourceName}</h4>
        {candidate.sourceAd === "120253643664030572" && <p className="fine">Historical challenger: 10 purchases, 1.56x ROAS (15 October-13 November 2026).</p>}
        {candidate.sourceAd === "120253644101680572" && <p className="notice">Exploratory image, not a proven winner: zero purchases on INR 254.27 historical spend (15 October-13 November 2026). Approve only as a limited-evidence test alongside the two videos.</p>}
        <p>Source ad {candidate.sourceAd} - Creative: {candidate.creativeName} ({candidate.sourceCreative}). Page: {candidate.pageName}. Post: {candidate.post}.</p>
        <p>New ad name: {candidate.plan.ad}. Purchase pixel: {candidate.pixelName} ({candidate.plan.pixelId}). Domain: {candidate.plan.conversionDomain}.</p>
        {candidate.variants && <p className="notice">Base Page post only. Source text variants and promotional metadata are not copied.</p>}
        <details><summary>Exact base post content and destination</summary><pre style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>{candidate.story}</pre></details>
        <button type="button" className="secondary" onClick={() => setPreview(preview === candidate.id ? null : candidate.id)}>Toggle creative preview</button>
        {preview === candidate.id && <MetaPreview account={expansion.ids[slot]?.creative ? plan.account : candidate.sourceAccount} creativeId={expansion.ids[slot]?.creative ?? candidate.sourceCreative}/>}
        {expansion.ids[slot]?.creative && <p>Target creative ID: {expansion.ids[slot]?.creative}. Target ad ID: {expansion.ids[slot]?.ad ?? "Not yet returned"}.</p>}
      </article>)}
      {!expansion.blocked && ["reviewed", "stopped"].includes(expansion.state) && <form action={action}>
        <input type="hidden" name="operation" value="create"/><input type="hidden" name="expansionId" value={review.id}/>
        <label className="creation-confirm"><input type="checkbox" name="confirm" value="yes" required disabled={pending || !creationEnabled}/>
          <span>I inspected both base posts and approve these exact two PAUSED additions to the existing ad set. No activation or budget increase.</span></label>
        <button disabled={pending || !creationEnabled}>Create two paused additions</button>
      </form>}
      {expansion.state === "paused" && <form action={action}>
        <input type="hidden" name="operation" value="review-activation"/><input type="hidden" name="expansionId" value={review.id}/>
        <button className="secondary" disabled={pending}>Review live three-ad setup for activation</button>
      </form>}
      {state.activation && expansion.state === "paused" && <div>
        <ChangeReview title="Activate two additions" rows={[
                    { label: "Account", value: `PoshakhINR (ID ${plan.account})` },
                    { label: "Exact change", value: "Activate only the two reviewed additions; leave the original ad and shared budget unchanged." },
                    { label: "Ads", value: review.candidates.map((candidate, slot) => `${candidate.plan.ad} (ID ${expansion.ids[slot]?.ad ?? "Not returned"})`).join("; ") },
                    { label: "Budget & dates", value: `Shared INR ${plan.budget}/day / ${plan.start} to ${plan.end} (India time)` },
                    { label: "Verified settings", value: "Inspect the fresh three-ad snapshot below for actual audience, creatives, inventory and attribution." }
                ]} consequence="The additions can deliver and spend within the existing shared budget, subject to Meta review and schedule. Allocation may change; sales are not guaranteed and the daily budget is not a strict cap."/>
        <details><summary>Fresh settings and three-ad activation snapshot</summary><pre style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>{JSON.stringify(state.activation.snapshot, null, 2)}</pre></details>
        <form action={action}>
          <input type="hidden" name="operation" value="activate"/><input type="hidden" name="expansionId" value={review.id}/>
          <input type="hidden" name="hash" value={state.activation.hash}/>
          <label className="creation-confirm"><input type="checkbox" name="confirmSpend" value="yes" required disabled={pending || !activationEnabled}/>
            <span>I approve activating these two additions under the existing shared INR {plan.budget}/day budget and displayed schedule. Spending is possible.</span></label>
          <button disabled={pending || !activationEnabled}>Activate only the two approved additions</button>
        </form>
      </div>}
      {expansion.state === "active" && <p className="notice">Both additions were verified configured ACTIVE. The original ad and shared budget were not updated. Meta review, schedule and delivery eligibility still apply.</p>}
    </div>}
  </section>;
}
