"use client";
import { useActionState } from "@/ads/use-action-state";
import { checkRetargetingAudiences,type AudienceState } from "./retargeting-actions";
export default function RetargetingAudiences({ account }: {
    account: string;
}) {
    const [state, action, pending] = useActionState(checkRetargetingAudiences, { status: "idle" } satisfies AudienceState);
    const websites = state.status === "ready" ? state.audiences.filter(audience => audience.subtype === "WEBSITE") : [];
    return <section className="card audience-section">
    <p className="eyebrow">RETARGETING AUDIENCES / READ ONLY</p><h2>Check existing website audiences</h2>
    <p>Inspect audiences Meta returns for account ending {account.slice(-4)}. This does not create, change or select an audience.</p>
    <form action={action}><input type="hidden" name="account" value={account}/>
      <button className="secondary" disabled={pending}>{pending ? "Checking Meta audiences…" : "Check website audiences"}</button></form>
    {state.status === "error" && <p className="error" role="alert">{state.message}</p>}
    {state.status === "ready" && <div>
      <p>{websites.length} website audiences among {state.audiences.length} custom audiences returned by Meta.</p>
      {websites.length === 0 && <p>Meta returned no website audiences. This does not establish that no eligible audience exists.</p>}
      {websites.map(audience => <article className="analysis-finding" key={audience.id}>
        <h3>{audience.name}</h3>
        <p>Audience ID {audience.id} · Pixel {audience.pixelId ?? "not returned"} · Delivery status {audience.deliveryCode === null
                    ? "not returned" : audience.deliveryCode === 200 ? "Meta reports ready (code 200)" : `code ${audience.deliveryCode}; check in Meta`}</p>
        <p>Operation status {audience.operationCode === null ? "not returned" : `code ${audience.operationCode}`} · Estimated audience size {audience.lower !== null && audience.upper !== null ? `${audience.lower.toLocaleString("en-IN")}–${audience.upper.toLocaleString("en-IN")}` : "not returned"}</p>
        <p>{audience.simpleRule ? `Recognized simple rule: ${audience.simpleRule.event} from pixel ${audience.simpleRule.pixelId}, ${audience.simpleRule.days}-day retention. No exclusion is present in this returned rule.` :
                    "Audience rule was not returned or is too complex to interpret here. Review it in Meta."}</p>
      </article>)}
      <p className="fine">Status and sizes are Meta estimates, not a guarantee of delivery. The app recognizes only a single simple event rule; complex or missing rules remain unknown. Ad-set exclusions, product scope, overlap and tracking still need verification before recommending or creating a retargeting ad.</p>
    </div>}
  </section>;
}
