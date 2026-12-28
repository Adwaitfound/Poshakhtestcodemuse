"use client";
import { useActionState } from "@/ads/use-action-state";
import ChangeReview from "../change-review";
import MetaPreview from "../explorer/meta-preview";
import { postLaunchAction,type PostLaunchState } from "./post-launch-actions";
export default function PostLaunch({ creationEnabled, activationEnabled, recentIds }: {
    creationEnabled: boolean;
    activationEnabled: boolean;
    recentIds: string[];
}) {
    const [state, action, pending] = useActionState(postLaunchAction, { status: "idle", message: "" } satisfies PostLaunchState);
    const job = state.job, review = job?.review, plan = job?.activationPlan ?? review?.plan;
    return <section className="card audience-section" id="poshakhinr-launch">
    <p className="eyebrow">POSHAKHINR / EXISTING PAGE POST TEST</p>
    <h2>Review → create paused → approve activation</h2>
    <p>Reuse the base Page post from Keyhole Pichwai V1 in PoshakhINR (ending 2764). This creates a new target-account creative, not a copy of the source ad set, its learning, dynamic text variants or catalog promotions. No new media uploads.</p>
    <p className="fine">The source's historical 1.68× ROAS is not a forecast or proof of profit. ₹5,000/day is a proposed test budget, not a recommendation to scale. Tracking and break-even acquisition cost still require verification.</p>
    {!creationEnabled && <p className="notice">Paused creation is disabled by the full-creation safety gate. You can prepare a local review; no Meta writes are permitted until the operator explicitly enables it.</p>}
    {!activationEnabled && <p className="notice">Activation is separately disabled. Preparing or creating paused objects does not approve spending.</p>}
    <form action={action}>
      <input type="hidden" name="operation" value="prepare"/>
      <input type="hidden" name="sourceAccount" value="3802939053359868"/>
      <input type="hidden" name="sourceAd" value="120253644136970572"/>
      <label>Proposed PoshakhINR daily budget (INR)<input name="budget" type="number" min="0.01" step="0.01" defaultValue="5000" required disabled={pending}/></label>
      <p className="fine">The proposed schedule is tomorrow at 10:00 India time through seven days later. The exact dates are displayed for approval before any creation.</p>
      <button disabled={pending}>{pending ? "Checking…" : "Prepare PoshakhINR review — no Meta writes"}</button>
    </form>
    <details><summary>Recover an existing request from the persistent ledger</summary>
      <form action={action}><input type="hidden" name="operation" value="refresh"/>
        <label>Launch request ID<input name="jobId" required defaultValue={recentIds[0] ?? ""}/></label>
        <button className="secondary" disabled={pending}>Load ledger status</button>
      </form>
      {recentIds.length > 0 && <p className="fine">Recent request IDs: {recentIds.join(" · ")}</p>}
    </details>
    {state.message && <p role={state.status === "error" ? "alert" : "status"} className={state.status === "error" ? "error" : "notice"}>{state.message}</p>}
    {job && review && plan && <div>
      <h3>{plan.campaign}</h3>
      <p>Request {review.id} · Ledger status: <strong>{job.state}</strong></p>
      {job.problem && <p className="error" role="alert">{job.problem}</p>}
      {job.blockedStep && <p className="error" role="alert">The {job.blockedStep} request has no returned Meta ID. Continuation and automatic retry are blocked. Do not start a replacement campaign until this request has been investigated.</p>}
      {job.blockedStep === "campaign" && <form action={action}>
        <input type="hidden" name="operation" value="review-correction"/><input type="hidden" name="jobId" value={review.id}/>
        <button className="secondary" disabled={pending}>Review correction only after confirmed parameter rejection</button>
      </form>}
      <details><summary>Source reference details</summary><p>Source ad: {review.sourceName} (ID {review.sourceAd}); source creative: {review.creativeName || "Unnamed creative"} (ID {review.sourceCreative}).</p></details>
      {job.activationPlan && <p className="notice">The separately reviewed age-25 revision reflects your acknowledged external edit. The original age-18 creation approval remains in the audit history.</p>}
      <p className="fine">India is Meta's location-presence targeting, not a residency guarantee. Meta can return home, recent and frequent presence. The live activation review shows these actual settings and attribution; source reporting's 7-day-click / 1-day-view window is not automatically copied.</p>
      <ChangeReview title="Review existing-post test settings" rows={[
                { label: "Account", value: `PoshakhINR (ID ${plan.account})` },
                { label: "Objects", value: `Campaign ${plan.campaign} / ad set ${plan.adset} / ad ${plan.ad}` },
                { label: "Creation scope", value: "One new target-account creative using the base Page post, plus one PAUSED campaign, ad set and ad. Not a copy of source learning or variants." },
                { label: "Creative & Page", value: `${review.creativeName || "Unnamed creative"} / Page ${review.pageName} / post ${review.post}` },
                { label: "Audience", value: `India, ages ${plan.minAge}-${plan.maxAge === 65 ? "65+" : plan.maxAge}, all genders, broad manual, no value rules. Check actual location presence in the live snapshot.` },
                { label: "Tracking", value: `Website Purchase / ${review.pixelName} (pixel ID ${plan.pixelId}) / ${plan.conversionDomain}` },
                { label: "Budget", value: `INR ${plan.budget}/day on the ad set; nominal seven-day amount INR ${(Number(plan.budget) * 7).toLocaleString("en-IN")}. Neither is a strict spending cap.` },
                { label: "Dates", value: `${plan.start} to ${plan.end} (India time)` }
            ]} consequence="Paused creation does not activate delivery or approve spending. Only a separate fresh activation approval can enable delivery. This settings summary is not the current live-status snapshot; inspect the ledger state above and live review below."/>
      <details><summary>Source content and destination review</summary><pre style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>{review.story}</pre></details>
      {review.variants && <p className="notice">The source has asset-feed variants. This test reuses only its base existing Page post, not those variants. Inspect the new creative's actual content again before activation.</p>}
      {Object.entries(job.ids).length > 0 && <ul className="fine">
        {job.ids.creative && <li>Creative: {review.sourceName} — existing Page post (ID {job.ids.creative})</li>}
        {job.ids.campaign && <li>Campaign: {plan.campaign} (ID {job.ids.campaign})</li>}
        {job.ids.adset && <li>Ad set: {plan.adset} (ID {job.ids.adset})</li>}
        {job.ids.ad && <li>Ad: {plan.ad} (ID {job.ids.ad})</li>}
      </ul>}
      {job.ids.creative && <MetaPreview key={job.ids.creative} account={plan.account} creativeId={job.ids.creative}/>}
      {state.correction && job.blockedStep === "campaign" && <div>
        <p className="notice">A one-time exact-body/key recovery confirmed HTTP 400 / Meta code 100. No matching campaign was returned. This revised request explicitly disables ad-set budget sharing; it uses a new recorded key and preserves the original request in the audit history.</p>
        <pre style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>{JSON.stringify(state.correction.request, null, 2)}</pre>
        <form action={action}>
          <input type="hidden" name="operation" value="create-correction"/><input type="hidden" name="jobId" value={review.id}/>
          <input type="hidden" name="hash" value={state.correction.hash}/>
          <label className="creation-confirm"><input type="checkbox" name="confirmCorrection" value="yes" required disabled={pending || !creationEnabled}/>
            <span>I approve the corrected PAUSED campaign and continuation of the remaining PAUSED ad set and ad, with the same displayed ₹{plan.budget}/day and dates. No activation.</span></label>
          <button disabled={pending || !creationEnabled}>Create corrected paused test</button>
        </form>
      </div>}
      {!job.blockedStep && (job.state === "reviewed" || job.state === "stopped") && <form action={action}>
        <input type="hidden" name="operation" value="create"/><input type="hidden" name="jobId" value={review.id}/>
        <label className="creation-confirm"><input type="checkbox" name="confirm" value="yes" required disabled={pending || !creationEnabled}/>
          <span>I approve these exact target-account objects as PAUSED. They will appear in Ads Manager. This is not approval to activate or spend.</span></label>
        <button disabled={pending || !creationEnabled}>{job.state === "stopped" ? "Continue only verified / unsent paused steps" : "Create reviewed paused test in PoshakhINR"}</button>
      </form>}
      {job.state === "paused" && <form action={action}>
        <input type="hidden" name="operation" value="review-activation"/><input type="hidden" name="jobId" value={review.id}/>
        <button className="secondary" disabled={pending}>Read live settings for activation review</button>
      </form>}
      {job.state === "paused" && state.activation && <div>
        <ChangeReview title="Activate the reviewed test" rows={[
                    { label: "Account", value: `PoshakhINR (ID ${plan.account})` },
                    { label: "Exact change", value: "Activate the reviewed ad, then ad set, then campaign; no budget or schedule update." },
                    { label: "Target", value: `${plan.campaign} (ID ${job.ids.campaign}) / ${plan.adset} (ID ${job.ids.adset}) / ${plan.ad} (ID ${job.ids.ad})` },
                    { label: "Budget & dates", value: `INR ${plan.budget}/day / ${plan.start} to ${plan.end} (India time)` },
                    { label: "Verified settings", value: "Inspect the fresh live snapshot below for actual audience, attribution, creative content and inventory. Approval expires in ten minutes." }
                ]} consequence="Delivery and spending become possible, subject to Meta review, schedule and eligibility. Daily budgets are not strict caps; sales and profit are not guaranteed. Changes detected after review block activation."/>
        <p>Check the actual new creative, all settings and inventory below. Approval expires in ten minutes; any detected change blocks activation. Children are activated first and the paused campaign last.</p>
        <details open><summary>Exact live settings and creative content</summary><pre style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>{JSON.stringify(state.activation.snapshot, null, 2)}</pre></details>
        <form action={action}>
          <input type="hidden" name="operation" value="activate"/><input type="hidden" name="jobId" value={review.id}/>
          <input type="hidden" name="hash" value={state.activation.hash}/>
          <label className="creation-confirm"><input type="checkbox" name="confirmSpend" value="yes" required disabled={pending || !activationEnabled}/>
            <span>I approve activating this exact PoshakhINR test at ₹{plan.budget}/day for the displayed schedule. I understand it may spend money and sales are not guaranteed.</span></label>
          <button disabled={pending || !activationEnabled}>Activate approved PoshakhINR test</button>
        </form>
      </div>}
      {["creating", "activating", "activation_uncertain"].includes(job.state) && <p className="error">Do not resubmit. An interrupted or uncertain write requires inspection of the persistent ledger and Ads Manager. This app does not automatically retry status updates.</p>}
      {job.state === "active" && <p className="notice">Configured ACTIVE. Meta review, the schedule and delivery eligibility still apply. This is not confirmation of impressions, purchases or profitability.</p>}
      {job.state === "activation_uncertain" && <form action={action}>
        <input type="hidden" name="operation" value="review-edited-age"/><input type="hidden" name="jobId" value={review.id}/>
        <button className="secondary" disabled={pending}>Review my acknowledged change from age 18 to 25</button>
      </form>}
      {state.editedActivation && job.state === "activation_uncertain" && <div>
        <ChangeReview title="Review acknowledged age-25 activation" rows={[
                    { label: "Account", value: `PoshakhINR (ID ${plan.account})` },
                    { label: "Campaign", value: `${plan.campaign} (ID ${job.ids.campaign})` },
                    { label: "Exact change", value: "Activate only the still-paused campaign after verifying already-ACTIVE children. No repeated child updates." },
                    { label: "Audience", value: "Acknowledged external change to ages 25-65+; review all revised live settings below." },
                    { label: "Budget & dates", value: `INR ${plan.budget}/day / ${plan.start} to ${plan.end} (India time)` }
                ]} consequence="Activating the campaign can enable spending at the displayed budget and schedule. This is a fresh approval of revised settings, not reuse of the original age-18 approval. Sales are not guaranteed."/>
        <p>Only the still-paused campaign will be activated. The ad and ad set must already be ACTIVE with exactly these returned settings; no child status update will be repeated.</p>
        <details open><summary>Revised live settings</summary><pre style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>{JSON.stringify(state.editedActivation.snapshot, null, 2)}</pre></details>
        <form action={action}>
          <input type="hidden" name="operation" value="activate-edited-age"/><input type="hidden" name="jobId" value={review.id}/>
          <input type="hidden" name="hash" value={state.editedActivation.hash}/>
          <label className="creation-confirm"><input type="checkbox" name="confirmSpend" value="yes" required disabled={pending || !activationEnabled}/>
            <span>I approve ages 25–65+ and activating this campaign at ₹{plan.budget}/day for the displayed dates. Spending may occur and sales are not guaranteed.</span></label>
          <button disabled={pending || !activationEnabled}>Activate campaign with approved age-25 settings</button>
        </form>
      </div>}
    </div>}
  </section>;
}
