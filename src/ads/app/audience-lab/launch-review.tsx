"use client";
import { useActionState } from "@/ads/use-action-state";
import type { LabPlan } from "../../lib/audience-lab";
import { audienceLaunchAction,type AudienceLaunchState } from "./launch-actions";
const initial: AudienceLaunchState = { status: "idle", message: "" };
const money = (value: number) => new Intl.NumberFormat("en-IN", {
    style: "currency", currency: "INR", minimumFractionDigits: 2
}).format(value);
export default function AudienceLaunchReview({ plan, onMap }: {
    plan: LabPlan;
    onMap: (mappings: Record<string, string>) => void;
}) {
    const [state, action, pending] = useActionState(audienceLaunchAction, initial);
    const job = state.job, review = job?.review;
    const samePlan = review && JSON.stringify(review.plan) === JSON.stringify(plan);
    return <section className="card">
    <h3>Create this batch paused</h3>
    <p className="fine">Advanced, approval-controlled workflow. Preparing is read-only in Meta. Creation needs two enabled safety gates and explicit approval; nothing here activates ads. A creative note is not a real asset.</p>
    <details><summary>Prepare assets and exact India-time schedule</summary>
      <form action={action}>
        <input type="hidden" name="operation" value="prepare"/>
        <input type="hidden" name="plan" value={JSON.stringify(plan)}/>
        <fieldset disabled={pending}>
          <div className="planner-fields">
            <label>Campaign name<input name="campaign" maxLength={200} required defaultValue="Poshakh - controlled test"/></label>
            <label>Purchase pixel ID<input name="pixel" inputMode="numeric" pattern="[0-9]{1,30}" required/></label>
            <label>Start (India time)<input type="datetime-local" name="start" required/></label>
            <label>End (India time)<input type="datetime-local" name="end" required/></label>
            {plan.creatives.map((note, index) => <label key={index}>Creative {index + 1} ID - {note}
              <input name={`creative${index + 1}`} inputMode="numeric" pattern="[0-9]{1,30}" required/></label>)}
          </div>
          <p className="fine">Use existing creatives owned by this account with a promotable Page and supported Poshakh destination. Audience/age tests repeat all three creatives in every cell; creative tests use the asset assigned to each note. Review product, offer, stock and rights yourself. Creative comparisons must keep the product and offer unchanged. Unsupported demographics, variants, destinations or value rules block creation.</p>
          <label><input type="checkbox" required name="assetReview" value="yes"/> I will inspect the returned creatives; the product/offer, stock, rights and tracking are suitable for this controlled comparison.</label>
          <button type="submit">{pending ? "Checking..." : "Prepare read-only launch review"}</button>
        </fieldset>
      </form>
    </details>
    <details><summary>Resume a saved launch review</summary>
      <form action={action}><input type="hidden" name="operation" value="load"/>
        <label>Review ID<input name="jobId" required maxLength={36}/></label>
        <button disabled={pending}>Load shared approval ledger</button>
      </form>
    </details>
    {state.message && <p className={state.status === "error" ? "error" : "notice"} role={state.status === "error" ? "alert" : "status"}>{state.message}</p>}
    {job && review && <>
      <h4>Stored batch - account ending {review.account.slice(-4)}</h4>
      <p>Review ID: <code className="wrap-anywhere">{review.id}</code><br />State: <strong>{job.state}</strong></p>
      <p className="fine">Creation review checked {job.creationReviewedAt}; expires after 24 hours and always before the scheduled start. Original settings remain immutable.</p>
      <p>{review.campaign}<br />{money(review.totalDaily)}/day allocated, {money(Number(review.perCellDaily))}/cell/day.
        {" "}{money(review.nominalTotal)} nominal exposure, not a spending cap.<br />
        {review.start} to {review.end}. India, manual audience, website Purchase, 7-day click, no value rules.</p>
      <p>{review.steps.filter(step => step.kind === "adset").length} ad sets, {review.steps.filter(step => step.kind === "ad").length} ads.
        Pixel {review.pixel}; destination {review.domain}.</p>
      {!samePlan && <p className="notice">This immutable review differs from the current planner. Execution and recovered mappings refer to the stored review, never the edited plan. Prepare a new review for changes.</p>}
      {job.problem && <p role="alert" className="error">{job.problem}</p>}
      <details><summary>Review exact settings and creative content</summary>
        {review.creatives.map((creative, index) => <article key={creative.id}>
          <h4>Creative {index + 1}: {creative.name} ({creative.id})</h4>
          <p>{creative.title}</p><p>{creative.body}</p>
          <pre>{creative.story}</pre>{creative.assetFeed && <pre>{creative.assetFeed}</pre>}
        </article>)}
        <pre>{JSON.stringify({ products: review.plan.products, creatives: review.plan.creatives, variable: review.plan.testVariable,
                cells: review.plan.cells?.filter(cell => review.plan.activeBatchKeys?.includes(cell.key)) }, null, 2)}</pre>
      </details>
      <details open={job.state === "stopped"}><summary>Durable step ledger and result IDs</summary>
        <ul>{job.objects.map(object => <li key={object.key}><code>{object.key}</code>: {object.state} - {object.id ?? "unknown ID; do not resend"}</li>)}</ul>
        <p className="fine">Requests are persisted before sending; an unknown outcome is never automatically retried. Known objects are reread before continuation. After a process interruption, reload this review ID, wait five minutes after the worker's last activity, then stop its expired local record and reconcile unknown IDs. Do not start a replacement batch.</p>
        {samePlan && job.state === "paused" && <button type="button" disabled={pending} onClick={() => onMap(Object.fromEntries(job.objects.filter(object => object.kind === "adset" && object.id).map(object => [object.key.slice(4), object.id!])))}>Use created ad-set IDs for results</button>}
      </details>
      {job.state === "creating" && <form action={action}>
        <input type="hidden" name="operation" value="stop-interrupted"/><input type="hidden" name="jobId" value={review.id}/>
        <label><input type="checkbox" name="confirmInterrupted" value="yes" required/> Inspect and stop this local worker only if it has expired; never resend an unknown request.</label>
        <button disabled={pending}>Recover interrupted local worker</button>
      </form>}
      {["reviewed", "stopped"].includes(job.state) && <form action={action}>
        <input type="hidden" name="operation" value="refresh-review"/><input type="hidden" name="jobId" value={review.id}/>
        <button disabled={pending}>Refresh unchanged creation review - read only</button>
      </form>}
      {["reviewed", "stopped"].includes(job.state) && <form action={action} key={`${review.id}-${job.state}-${job.creationHash}`}>
        <input type="hidden" name="operation" value="create"/><input type="hidden" name="jobId" value={review.id}/>
        <input type="hidden" name="hash" value={job.creationHash}/>
        <label><input type="checkbox" name="confirm" value="yes" required disabled={pending}/> Approve this exact stored batch and its total budget/schedule for PAUSED creation only. It adds objects; it does not replace existing spending or approve activation.</label>
        <button disabled={pending}>{pending ? "Checking ledger..." : job.state === "stopped" ? "Verify and continue safe remaining steps" : "Create exact batch PAUSED"}</button>
      </form>}
      {job.state === "stopped" && job.objects.some(object => object.state !== "confirmed") && <details>
        <summary>Reconcile an existing object after an uncertain response</summary>
        <form action={action}>
          <input type="hidden" name="operation" value="reconcile"/><input type="hidden" name="jobId" value={review.id}/>
          <label>Stopped step<select name="stepKey">{job.objects.filter(object => object.state !== "confirmed").map(object => <option key={object.key} value={object.key}>{object.key}</option>)}</select></label>
          <label>Exact existing Meta object ID<input name="objectId" required pattern="[0-9]{1,30}" inputMode="numeric"/></label>
          <label><input type="checkbox" name="confirmReconcile" value="yes" required/> I checked this exact object's identity in Ads Manager. Verify it and attach it locally without resending.</label>
          <button disabled={pending}>Verify existing object</button>
        </form>
      </details>}
      {job.state === "paused" && <form action={action}>
        <input type="hidden" name="operation" value="review-activation"/><input type="hidden" name="jobId" value={review.id}/>
        <button disabled={pending}>{pending ? "Reading actual settings..." : "Review actual batch before any activation"}</button>
      </form>}
      {state.activation && <section className="notice">
        <h4>Pre-activation check passed - still PAUSED</h4>
        <p>Read at {state.activation.reviewedAt}. Exact inventory, creative fingerprints, targeting, dates, per-cell and total budgets matched the stored plan.</p>
        <p>This snapshot is not spending approval or a delivery guarantee. It must be checked again immediately before any separately approved live activation; there is deliberately no activation button here.</p>
        <details><summary>Actual Meta settings snapshot</summary><pre>{JSON.stringify(state.activation.snapshot, null, 2)}</pre></details>
      </section>}
    </>}
  </section>;
}
