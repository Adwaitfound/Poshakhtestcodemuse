"use client";
import { useActionState } from "@/ads/use-action-state";
import type { CompleteCampaign } from "../../lib/complete-campaign";
import ChangeReview from "../change-review";
import CreativePreview from "../explorer/creative-preview";
import MetaPreview from "../explorer/meta-preview";
import { reviewCreative,type CreativeReviewState } from "./complete-actions";
const initial: CreativeReviewState = { status: "idle", message: "" };
export default function CreativeReviewForm({ plan, creativeName, submitAction, pending, disabled, onEdit }: {
    plan: CompleteCampaign;
    creativeName?: string | null;
    submitAction: (form: FormData) => void;
    pending: boolean;
    disabled: boolean;
    onEdit: () => void;
}) {
    const [review, reviewAction, reviewing] = useActionState(reviewCreative, initial);
    return <div>
    <ChangeReview title="Create a paused campaign" rows={[
            { label: "Account", value: `Account ending ${plan.account.slice(-4)} (ID ${plan.account})` },
            { label: "Objects", value: `Campaign: ${plan.campaign.trim()} / Ad set: ${plan.adset.trim()} / Ad: ${plan.ad.trim()}` },
            { label: "Exact change", value: "Create one campaign, one ad set and one ad, all PAUSED." },
            { label: "Creative", value: `${review.creative?.name || creativeName || "Name not loaded"} (ID ${plan.creativeId})` },
            { label: "Audience", value: `India / ${plan.audience === "advantage" ? "Advantage+" : "manual"} / ages ${plan.minAge}-${plan.maxAge === 65 ? "65+" : plan.maxAge} / ${plan.gender}.${plan.audience === "advantage" ? " Advantage+ may expand demographic suggestions." : ""}` },
            { label: "Purchase tracking", value: `Website Purchase / pixel ID ${plan.pixelId} / domain ${plan.conversionDomain}` },
            { label: "Daily budget", value: `INR ${plan.budget} per day on the new ad set; not a strict spending cap.` },
            { label: "Dates", value: `${plan.start} to ${plan.end} (India time)` }
        ]} consequence="Objects appear in Ads Manager but remain paused. This action does not activate them or approve spending. A later, separate activation could spend the configured budget. If a step fails, earlier objects may remain.">
      {!review.creative && <p className="notice">Next: load the creative, inspect its content and variants, then verify the full creative in Ads Manager before confirming.</p>}
      {disabled && <p className="notice">Creation is unavailable. Review does not enable the local creation gate.</p>}
    </ChangeReview>
    <form action={reviewAction}>
      <input type="hidden" name="account" value={plan.account}/><input type="hidden" name="creativeId" value={plan.creativeId}/>
      <button type="submit" disabled={reviewing || pending}>{reviewing ? "Loading creative…" : "Load creative details for review"}</button>
    </form>
    {review.message && <p className={review.status === "error" ? "error" : "fine"} role={review.status === "error" ? "alert" : "status"}>{review.message}</p>}
    {review.creative && <div>
      <CreativePreview url={review.creative.thumbnail} name={review.creative.name || review.creative.id}/>
      <MetaPreview account={plan.account} creativeId={plan.creativeId}/>
      <p>Creative: {review.creative.name || "(unnamed)"} · {review.creative.id}</p>
      {review.creative.title && <p>Title: {review.creative.title}</p>}{review.creative.body && <p>Copy: {review.creative.body}</p>}
      <details><summary>Show Meta story and destination details</summary><pre style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>{review.creative.story}</pre></details>
      {review.creative.assetFeed && <details><summary>Show Meta creative variants</summary><pre style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>{review.creative.assetFeed}</pre></details>}
      <p className="fine">A thumbnail may not show every placement or video. Review the story and variants above and verify the full creative in Ads Manager. The creative will be checked again before creation.</p>
      <form action={submitAction}>
        {Object.entries(plan).map(([key, value]) => <input key={key} type="hidden" name={key} value={String(value)}/>)}
        <input type="hidden" name="creativeFingerprint" value={review.creative.fingerprint}/>
        <label className="creation-confirm"><input type="checkbox" name="confirm" value="yes" required/><span>I reviewed this creative and approve creating these exact paused objects.</span></label>
        <button type="submit" disabled={pending || reviewing || disabled}>{pending ? "Creating paused objects…" : "Create paused campaign, ad set and ad"}</button>
      </form>
    </div>}
    <button type="button" className="secondary" disabled={pending || reviewing} onClick={onEdit}>Edit campaign details</button>
  </div>;
}
