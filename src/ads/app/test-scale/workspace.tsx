"use client";
import Link from "next/link";
import { useState } from "react";
import { audienceLabStorageKey,initialLabPlan,readLabPlan,type LabPlan } from "../../lib/audience-lab";
import { metricGuide } from "../../lib/metric-guide";
import { assessGrowth,carryGrowthBenchmark,type GrowthEntity,type GrowthEvidence } from "../../lib/test-scale";
import AudienceLab from "../audience-lab/testing-lab";
import GuidedSteps from "../guided-steps";
import MetricHelp from "../metric-help";
import ObjectDetails from "../object-details";
import { loadGrowthEvidence } from "./actions";
const money = (value: number | null) => value === null ? "Unavailable" : new Intl.NumberFormat("en-IN", {
    style: "currency", currency: "INR", maximumFractionDigits: 0
}).format(value);
const roas = (value: number | null) => value === null ? "N/A" : `${value.toFixed(2)}x`;
export default function TestScale() {
    const [lane, setLane] = useState("growth"), [account, setAccount] = useState("1556543769812764");
    const [evidence, setEvidence] = useState<GrowthEvidence | null>(null), [pending, setPending] = useState(false);
    const [error, setError] = useState(""), [message, setMessage] = useState("");
    const [level, setLevel] = useState<GrowthEntity["level"]>("campaign");
    const [breakEven, setBreakEven] = useState(""), [minimum, setMinimum] = useState("20");
    const [tracking, setTracking] = useState(false), [slot, setSlot] = useState(0);
    const [benchmark, setBenchmark] = useState<LabPlan | undefined>();
    const rules = { breakEvenRoas: breakEven.trim() ? Number(breakEven) : null, minimumPurchases: Number(minimum), trackingConfirmed: tracking };
    const validation = (rules.breakEvenRoas !== null && (!Number.isFinite(rules.breakEvenRoas) || rules.breakEvenRoas <= 0)) ||
        !Number.isInteger(rules.minimumPurchases) || rules.minimumPurchases < 5 || rules.minimumPurchases > 1000
        ? "Enter positive break-even ROAS and a whole purchase threshold from 5 to 1,000." : "";
    const entities = !validation ? evidence?.entities.filter(entity => entity.level === level)
        .sort((a, b) => b.month.spend - a.month.spend) ?? [] : [];
    async function refresh() {
        setPending(true);
        setError("");
        setEvidence(null);
        setMessage("");
        try {
            const result = await loadGrowthEvidence(account);
            if (result.status === "error")
                setError(result.message);
            else {
                setEvidence(result.data);
                setMessage("Performance loaded. Next, set your review goals, then inspect the results.");
            }
        }
        catch {
            setError("Growth report could not reach the server. No partial recommendations or live changes.");
        }
        finally {
            setPending(false);
        }
    }
    function carry(entity: GrowthEntity) {
        if (!evidence)
            return;
        try {
            const saved = localStorage.getItem(audienceLabStorageKey);
            const plan = saved === null ? initialLabPlan : readLabPlan(JSON.parse(saved));
            setBenchmark(carryGrowthBenchmark(plan, evidence, entity, slot));
            setLane("testing");
            setError("");
            setMessage("Benchmark prepared from your saved plan (or default if none). Review and apply in the testing lane; not saved or launched.");
        }
        catch (issue) {
            console.error("Growth benchmark transfer failed", { type: issue instanceof Error ? issue.name : "Unknown" });
            setError(issue instanceof Error ? issue.message : "Existing saved plan could not be read. It was not overwritten.");
        }
    }
    return <div className="audience-lab test-scale">
    <section className="card">
      <h1>Test &amp; Scale</h1>
      <p className="fine">Review evidence and plan tests. Paused test creation has a separate exact-change approval; nothing here activates ads. Suggestions are not proven winners or approval to spend.</p>
      <div className="lab-steps" aria-label="Test and scale lanes">
        <button type="button" aria-current={lane === "growth" ? "page" : undefined} onClick={() => setLane("growth")}>Review existing ads</button>
        <button type="button" aria-current={lane === "testing" ? "page" : undefined} onClick={() => setLane("testing")}>Plan a new test</button>
      </div>
    </section>
    {error && <div role="alert" className="error"><p>{error}</p><Link href="/ads/#connections" prefetch={false}>Check connections</Link></div>}
    {message && <p role="status" className="notice">{message}</p>}
    <div className="lab-panel" hidden={lane !== "growth"}>
      <GuidedSteps label="Existing ad review steps" steps={[
            { title: "Load performance", description: "Choose one account. Loading its results does not change ads or budgets.", content: <section className="card">
        <p className="fine">Compare the last 7 days, previous 7 days and last 30 days.</p>
        <div className="planner-fields">
          <label>Growth account<select value={account} disabled={pending} onChange={event => {
                        setAccount(event.target.value);
                        setEvidence(null);
                        setError("");
                        setTracking(false);
                        setBreakEven("");
                    }}><option value="1556543769812764">PoshakhINR (2764)</option><option value="3802939053359868">Source account (9868)</option></select></label>
        </div>
        <button type="button" disabled={pending} onClick={refresh}>{pending ? "Loading performance..." : "Load performance"}</button>
        {evidence && <p className="notice" role="status">Loaded {evidence.accountName}. Continue to Set review goals.</p>}
        <p className="fine">All-country delivery, not product-specific India audience results. A failed or incomplete read returns no growth recommendations.</p>
      </section>
            },
            { title: "Set review goals", description: "Enter your break-even return and confirm tracking only if you have checked it yourself.", content: <section className="card">
        <h3>When is a sale worth the ad cost?</h3>
        <p>Break-even ROAS is the purchase value needed for every ₹1 of ad spend to cover your costs. Leave it blank if you do not know; we will not mark anything ready for a scaling review.</p>
        <div className="planner-fields">
          <label>Your break-even purchase ROAS<input type="number" min="0.01" step="0.01" value={breakEven} onChange={event => setBreakEven(event.target.value)}/></label>
        </div>
        <label className="creation-confirm"><input type="checkbox" checked={tracking} onChange={event => setTracking(event.target.checked)}/>
          <span>I have independently verified Purchase tracking. This checkbox records my review, not an automatic tracking audit.</span></label>
        <details className="advanced-details"><summary>Advanced: change the evidence threshold</summary>
          <label>30-day purchase screening threshold<input type="number" min="5" max="1000" value={minimum} onChange={event => setMinimum(event.target.value)}/></label>
          <p className="fine">Default: 20 purchases over 30 days, plus at least five in each recent week. These are screening rules, not significance tests.</p>
        </details>
        {validation && <p role="alert" className="error">{validation}</p>}
        <p className="fine">Tracking is a manual check. Stock, returns, margin, creative fatigue and attribution delays still need review. No sales or profit are guaranteed.</p>
      </section>
            },
            { title: "Review next actions", description: "Open a result to see why it needs review. A scaling suggestion is not permission to increase spending.", content: <>
      {!evidence && <p className="notice">No performance loaded yet. Go back to Load performance. If the connection failed, <Link href="/ads/#connections" prefetch={false}>check your connection</Link>.</p>}
      {validation && <p className="error" role="alert">{validation} Go back to Set review goals.</p>}
      {evidence && <>
        <section className="card">
          <h2>{evidence.accountName}</h2>
          <MetricHelp />
          <details className="advanced-details"><summary>Reporting dates &amp; measurement details</summary>
          <p className="fine">Read at {evidence.fetchedAt}. {evidence.attribution}. Currency INR / Asia/Kolkata.</p>
          <p>Recent: {evidence.windows.recent.since} to {evidence.windows.recent.until}<br />
            Previous: {evidence.windows.previous.since} to {evidence.windows.previous.until}<br />
            30 days: {evidence.windows.month.since} to {evidence.windows.month.until}</p></details>
          <div className="planner-fields">
            <label>Review level<select value={level} onChange={event => {
                            const value = event.target.value;
                            if (value === "campaign" || value === "adset" || value === "ad")
                                setLevel(value);
                        }}><option value="campaign">Campaigns</option><option value="adset">Ad sets</option><option value="ad">Ads & creatives</option></select></label>
          </div>
          <p className="fine">Levels overlap: campaign, ad-set and ad figures must not be added together. ROAS/CPA are recalculated from spend/value/purchases, not averaged across daily rows. Daily attributed counts may reflect Meta reporting precision rather than distinct orders.</p>
          {!entities.length && !validation && <p>No supported sales objects returned at this level.</p>}
          <div className="lab-cell-list">{entities.map(entity => {
                            const decision = assessGrowth(entity, rules);
                            return <details className="lab-cell" key={entity.id}><summary>
              <span><strong>{entity.name}</strong><small>{entity.level} · {entity.status} · 30-day ROAS {roas(entity.month.roas)} · {entity.month.purchases.toLocaleString("en-IN")} purchases</small></span>
              <span className="badge warning">{decision.direction}</span>
            </summary><div className="lab-cell-body">
              <p>{decision.reason}</p>
              <ObjectDetails account={evidence.account} campaign={entity.campaign} adset={entity.level === "adset" ? entity.id : undefined} ad={entity.level === "ad" ? entity.id : undefined} creative={entity.creative?.id}/>
              <div className="lab-table"><table><thead><tr><th>Window</th><th>{metricGuide.spend.label}</th><th>{metricGuide.purchases.label}</th><th>{metricGuide.value.label}</th><th>{metricGuide.roas.label}</th><th>{metricGuide.cpa.label}</th></tr></thead><tbody>
                {([["Recent 7 days", entity.recent], ["Previous 7 days", entity.previous], ["30 days", entity.month]] as const).map(([label, metric]) => {
                                    return <tr key={label}><td>{label}</td><td>{money(metric.spend)}</td><td>{metric.purchases}</td>
                    <td>{money(metric.value)}</td><td>{roas(metric.roas)}</td><td>{money(metric.cpa)}</td></tr>;
                                })}
              </tbody></table></div>
              <p>Recent versus previous ROAS: {decision.roasChange === null ? "Not comparable" : `${decision.roasChange.toFixed(1)}%`}.
                Current object daily budget: {money(entity.dailyBudget)}. An ad has no independent daily budget; a missing ad-set budget can indicate campaign-budget allocation.</p>
              {decision.cartGap && <p className="notice">Cart-heavy signal: {entity.month.carts} reported cart events versus {entity.month.purchases} purchases. Investigate checkout, offer and tracking before an audience or retargeting test. Events are not distinct people or a linked funnel.</p>}
              {entity.creative && <p>Creative: {entity.creative.name || "Name not returned"}</p>}
              <ul>{decision.missing.map(item => <li key={item}>{item}</li>)}</ul>
              <p><Link href={`/ads/explorer?${new URLSearchParams({ account: evidence.account, campaign: entity.campaign, range: "30d" })}`}>Inspect campaign, products and creatives</Link></p>
              {decision.direction === "Review a controlled scaling test" && <p className="notice">Next: review a small, bounded budget-change test and its loss limits in the proper campaign/ad-set budget flow. No increase is proposed or executed automatically here; monitor attribution and economics after any separately approved change.</p>}
              {entity.level === "ad" && entity.creative && entity.month.purchases >= 5 && entity.month.cpa !== null && <>
                <label>Use as the creative note for<select value={slot} onChange={event => setSlot(Number(event.target.value))}>
                  <option value="0">Product 1</option><option value="1">Product 2</option><option value="2">Product 3</option>
                </select></label>
                <button type="button" className="secondary" onClick={() => carry(entity)}>Review this ad for my test plan</button>
              </>}
              <p className="fine">Benchmark transfer copies a source-labelled creative note and dated CPA reference into a review draft. It does not copy targeting, products, budgets, delivery learning or account-specific creatives into Meta. It is not a scaling endorsement.</p>
            </div></details>;
                        })}</div>
        </section>
      </>}
      </> }
        ]} finish={<button type="button" onClick={() => setLane("testing")}>Next: plan a new test</button>}/>
    </div>
    <div className="lab-panel" hidden={lane !== "testing"}>
      <AudienceLab benchmark={benchmark} onBenchmarkUsed={() => setBenchmark(undefined)}/>
    </div>
  </div>;
}
