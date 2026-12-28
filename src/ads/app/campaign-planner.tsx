"use client";
import { useEffect,useState } from "react";
import { calculatePlan,campaignPlanStorageKey,initialPlan,plannerAccounts,readCampaignPlan,readCampaignPlanRecovery,type CampaignPlan } from "../lib/planner";
import { storefrontProductUrl } from "../lib/storefront-products";
import ChangeReview from "./change-review";
import StorefrontBrowser from "./create/storefront-browser";
import DraftRecovery from "./draft-recovery";
const money = (value: number) => new Intl.NumberFormat("en-IN", {
    style: "currency", currency: "INR", maximumFractionDigits: 2
}).format(value);
export default function CampaignPlanner() {
    const [plan, setPlan] = useState<CampaignPlan>(initialPlan);
    const [ready, setReady] = useState(false);
    const [message, setMessage] = useState("");
    const [error, setError] = useState("");
    useEffect(() => {
        try {
            const saved = localStorage.getItem(campaignPlanStorageKey);
            if (saved !== null) {
                const parsed = readCampaignPlan(JSON.parse(saved));
                calculatePlan(parsed);
                setPlan(parsed);
                setMessage("Saved plan loaded from this browser.");
            }
        }
        catch (issue) {
            console.error("Two-account plan read failed", { type: issue instanceof Error ? issue.name : "Unknown" });
            setError("Could not load the saved plan. It has not been overwritten; check browser storage before saving a replacement.");
        }
        setReady(true);
    }, []);
    let totals: ReturnType<typeof calculatePlan> | null = null;
    let validation = "";
    try {
        totals = calculatePlan(plan);
    }
    catch (issue) {
        validation = issue instanceof Error ? issue.message : "The plan is invalid.";
    }
    function update(key: keyof CampaignPlan, value: string) {
        setPlan(current => ({ ...current, [key]: value }));
        setMessage("Unsaved changes.");
        setError("");
    }
    function save() {
        if (validation) {
            setError(validation);
            return;
        }
        try {
            localStorage.setItem(campaignPlanStorageKey, JSON.stringify(plan));
            setError("");
            setMessage("Plan saved in this browser on this device.");
        }
        catch (issue) {
            console.error("Two-account plan save failed", { type: issue instanceof Error ? issue.name : "Unknown" });
            setError("Could not save the plan. Check browser storage and try again.");
        }
    }
    return <section id="planner">
    <div className="section-heading">
      <div><p className="eyebrow">DRAFT / NO SPENDING</p><h2>Campaign test planner</h2></div>
      <span className="badge warning">Planning only</span>
    </div>
    <div className="card">
      <p>Draft an India test for both accounts. Add your Shopify product links and chosen existing images or videos when ready.</p>
      <p className="notice"><strong>No campaigns will be created.</strong> Budgets below are estimates, not enforced caps. Approval, spending controls and purchase tracking verification are still needed before launch.</p>
      <DraftRecovery storageKey="poshakh-two-account-plan-recovery-v1" account={plannerAccounts} value={{ account: plannerAccounts, plan }} validate={readCampaignPlanRecovery} paused={!ready} scopeNote="This budget draft covers both accounts ending 9868 and 2764; incomplete inputs can be recovered, not launched." onResume={draft => { setPlan(draft.plan); setError(""); setMessage("Two-account draft resumed. Your explicit saved draft is unchanged."); }}/>
      <div className="planner-fields">
        <label>Account 9868 daily budget (₹)<input type="number" min="0.01" max="10000000" step="0.01" value={plan.budget9868} onChange={e => update("budget9868", e.target.value)}/></label>
        <label>Account 2764 daily budget (₹)<input type="number" min="0.01" max="10000000" step="0.01" value={plan.budget2764} onChange={e => update("budget2764", e.target.value)}/></label>
        <label>Test duration (days)<input type="number" min="1" max="365" step="1" value={plan.days} onChange={e => update("days", e.target.value)}/></label>
      </div>
      <details className="advanced-details"><summary>Advanced: hypothetical order goal &amp; ROAS arithmetic</summary>
        <div className="planner-fields">
          <label>Store order goal per day<input type="number" min="1" max="100000" step="1" value={plan.orders} onChange={e => update("orders", e.target.value)}/></label>
          <label>Purchase ROAS target<input type="number" min="0.01" max="100" step="0.01" value={plan.roas} onChange={e => update("roas", e.target.value)}/></label>
        </div>
      {totals && <dl className="planner-totals">
        <div><dt>Combined daily budget</dt><dd>{money(totals.daily)}</dd></div>
        <div><dt>9868 planned total</dt><dd>{money(totals.total9868)}</dd></div>
        <div><dt>2764 planned total</dt><dd>{money(totals.total2764)}</dd></div>
        <div><dt>Combined planned total</dt><dd>{money(totals.total)}</dd></div>
        <div><dt>Illustrative spend per order</dt><dd>{money(totals.costPerOrder)}</dd></div>
        <div><dt>Revenue needed per day for target ROAS</dt><dd>{money(totals.revenueTarget)}</dd></div>
        <div><dt>Revenue per order at the order goal</dt><dd>{money(totals.revenuePerOrder)}</dd></div>
      </dl>}
      <p className="fine">The per-order figures assume every goal order is attributable to this spend; store orders and Meta-attributed orders are different. ROAS is not profit or a guarantee. Meta delivery can vary from daily budgets.</p>
      </details>
      {validation && <p className="error" role="alert">{validation} Check budgets/duration, or open Advanced to fix the hypothetical goals.</p>}
      {totals && <ChangeReview planning title="Review the two-account budget draft" rows={[
                { label: "Accounts", value: "Source (9868), ID 3802939053359868 / PoshakhINR (2764), ID 1556543769812764" },
                { label: "Budget", value: `${money(Number(plan.budget9868))}/day for 9868 + ${money(Number(plan.budget2764))}/day for 2764 = ${money(totals.daily)}/day. ${money(totals.total)} nominal total, not an enforced cap.` },
                { label: "Dates", value: `${plan.days} proposed days; no launch start/end schedule configured.` },
                { label: "Audience & creatives", value: "India test notes only. Exact audience/ad-set settings are not selected here; inspect the product and creative notes below." },
                { label: "Exact change", value: "Save local planning notes only; no objects, budget changes or activation." }
            ]} consequence="Saving does not spend or transfer settings to a launch form. Any future launch needs verified tracking, stock/economics, exact assets, dates, controls and separate approval."/>}
      <div className="planner-notes">
        <details className="advanced-details"><summary>Optional: find storefront product links</summary><StorefrontBrowser onSelect={product => {
            const links = plan.productLinks.split(/\r?\n/).map(link => link.trim()).filter(Boolean);
            const url = storefrontProductUrl(product.handle);
            if (links.includes(url)) {
                setMessage("This product link is already in the draft.");
                return;
            }
            if (links.length >= 50) {
                setError("The draft already has 50 product links. Remove a link before choosing another product.");
                return;
            }
            update("productLinks", [...links, url].join("\n"));
        }}/></details>
        <label>Shopify product links (optional, one HTTPS URL per line)<textarea rows={4} value={plan.productLinks} onChange={e => update("productLinks", e.target.value)} placeholder="Add product links later"/></label>
        <label>Existing image and video selections (optional)<textarea rows={3} maxLength={5000} value={plan.creativeNotes} onChange={e => update("creativeNotes", e.target.value)} placeholder="Describe or link your existing content; no creatives are generated"/></label>
      </div>
      <p className="fine">Save stores this draft only in this browser on this device, including after sign-out. It is not synced or backed up. Don’t include passwords, tokens or customer information.</p>
      <button type="button" disabled={!ready || !!validation} onClick={save}>Save draft on this device</button>
      {message && <p className="fine planner-feedback" role="status">{message}</p>}
      {error && <p className="error planner-feedback" role="alert">{error}</p>}
      <p className="fine planner-feedback">Review spend and Shopify orders daily; Meta attribution can change after reporting. Reassess after 3–5 days and at day 7. This app does not monitor, pause or adjust ads automatically.</p>
    </div>
  </section>;
}
