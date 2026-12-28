"use client";
import Link from "next/link";
import { useEffect,useRef,useState } from "react";
import { audienceLabStorageKey,audienceThemes,buildAudienceTest,historicalCpa,independentLabPlan,initialLabPlan,rankAudienceResults,readLabPlan,targetingTypes,validateTestDesign,type AudienceCell,type CellResult,type Interest,type LabPlan,type TargetingType } from "../../lib/audience-lab";
import { appendAudienceTestHistory,audienceTestHistoryKey,createAudienceTestHistoryEntry,readAudienceTestHistory,removeAudienceTestHistoryEntry,type AudienceTestHistoryEntry } from "../../lib/audience-test-history";
import { metricGuide } from "../../lib/metric-guide";
import ChangeReview from "../change-review";
import DraftRecovery from "../draft-recovery";
import MetricHelp from "../metric-help";
import ObjectDetails from "../object-details";
import { loadTestResults,searchInterests } from "./actions";
import CompetitorTests from "./competitor-tests";
import AudienceLaunchReview from "./launch-review";
import ProductRecommendations from "./product-recommendations";
const money = (value: number) => new Intl.NumberFormat("en-IN", {
    style: "currency", currency: "INR", maximumFractionDigits: 0
}).format(value);
export default function AudienceLab({ benchmark, onBenchmarkUsed }: {
    benchmark?: LabPlan;
    onBenchmarkUsed?: () => void;
} = {}) {
    const [step, setStep] = useState(0);
    const stepLabels = ["Choose products", "Set audiences", "Review budget", "Check results"];
    const stepHelp = [
        "Choose three products, review the suggested ideas, then apply them to your plan.",
        "Open an ad set, prepare a search, then verify and select real Meta options.",
        "Check the budget, then optionally prepare a separate PAUSED creation review. Nothing activates ads here.",
        "If you already have test ad sets, map their IDs and read the results."
    ];
    const [recommendationRevision, setRecommendationRevision] = useState(0);
    const heading = useRef<HTMLHeadingElement>(null);
    const stepPicker = useRef<HTMLDetailsElement>(null);
    const previousStep = useRef(step);
    useEffect(() => {
        if (step !== previousStep.current)
            heading.current?.focus({ preventScroll: true });
        previousStep.current = step;
    }, [step]);
    useEffect(() => {
        try {
            const saved = localStorage.getItem(audienceTestHistoryKey);
            setHistory(saved === null ? [] : readAudienceTestHistory(JSON.parse(saved)));
            setHistoryReady(true);
        }
        catch (issue) {
            console.error("Audience test history could not be read", { type: issue instanceof Error ? issue.name : "Unknown" });
            setHistoryError("Saved test history could not be read. It was not overwritten; check browser storage.");
        }
    }, []);
    const [plan, setPlan] = useState<LabPlan>(initialLabPlan);
    const [theme, setTheme] = useState("cell-2"), [query, setQuery] = useState("Handloom");
    const [searchType, setSearchType] = useState<TargetingType>("interests");
    const [found, setFound] = useState<{
        account: string;
        theme: string;
        query: string;
        items: Interest[];
    } | null>(null);
    const [pending, setPending] = useState(false), [error, setError] = useState(""), [message, setMessage] = useState("");
    const [mappings, setMappings] = useState<Record<string, string>>({});
    const [since, setSince] = useState(""), [until, setUntil] = useState("");
    const [results, setResults] = useState<{
        rows: CellResult[];
        signature: string;
        checkedAt: string;
    } | null>(null);
    const [history, setHistory] = useState<AudienceTestHistoryEntry[]>([]);
    const [historyReady, setHistoryReady] = useState(false), [historyError, setHistoryError] = useState("");
    const [decisionNote, setDecisionNote] = useState(""), [confirmHistoryRemoval, setConfirmHistoryRemoval] = useState("");
    let test: ReturnType<typeof buildAudienceTest> | null = null, validation = "";
    try {
        test = buildAudienceTest(plan);
    }
    catch (issue) {
        validation = issue instanceof Error ? issue.message : "Invalid test plan.";
    }
    const signature = JSON.stringify({ plan, mappings, since, until });
    const currentResults = results?.signature === signature ? results.rows : null;
    const ranked = currentResults && test ? rankAudienceResults(currentResults, Number(plan.targetPurchases), plan.breakEvenRoas.trim() ? Number(plan.breakEvenRoas) : null) : [];
    const testDesign = test ? validateTestDesign(test.activeCells, plan.testVariable ?? "audience") : null;
    function update(patch: Partial<LabPlan>) {
        setPlan(current => ({ ...current, ...patch }));
        setMessage("Unsaved plan changes.");
        setError("");
    }
    function updateCell(key: string, patch: Partial<AudienceCell>) {
        update({ cells: plan.cells?.map(cell => cell.key === key ? { ...cell, ...patch } : cell) });
    }
    function storage(operation: "save" | "load") {
        try {
            if (operation === "save") {
                readLabPlan(plan);
                localStorage.setItem(audienceLabStorageKey, JSON.stringify(plan));
                setMessage("Plan saved on this browser/device only. No ads created.");
            }
            else {
                const saved = localStorage.getItem(audienceLabStorageKey);
                if (!saved)
                    throw new Error("No saved audience plan exists on this browser.");
                const loaded = independentLabPlan(JSON.parse(saved));
                setPlan(loaded);
                setTheme(loaded.cells?.find(cell => cell.themeId !== "broad")?.key ?? "");
                setRecommendationRevision(current => current + 1);
                setMappings({});
                setFound(null);
                setResults(null);
                setMessage("Saved plan loaded. Live interest availability and results must be rechecked.");
            }
            setError("");
        }
        catch (issue) {
            console.error("Audience lab storage failed", { type: issue instanceof Error ? issue.name : "Unknown" });
            setError(issue instanceof Error ? issue.message : "Browser storage failed. Existing data was not overwritten.");
        }
    }
    async function lookup() {
        setPending(true);
        setError("");
        setFound(null);
        try {
            const response = await searchInterests(plan.account, query, searchType);
            if (response.status === "error")
                setError(response.message);
            else {
                setFound({ account: plan.account, theme, query, items: response.data });
                setMessage(`${response.data.length} interest options returned. Select only relevant matches; names alone are not eligibility approval.`);
            }
        }
        catch {
            setError("Interest search could not reach the server. No targeting was changed.");
        }
        finally {
            setPending(false);
        }
    }
    function saveHistory() {
        try {
            if (!results || !currentResults)
                throw new Error("Load current results before saving this test history.");
            const saved = localStorage.getItem(audienceTestHistoryKey);
            const latest = saved === null ? [] : readAudienceTestHistory(JSON.parse(saved));
            const entry = createAudienceTestHistoryEntry({ id: crypto.randomUUID(), savedAt: new Date().toISOString(),
                checkedAt: results.checkedAt, period: { since, until }, plan, results: currentResults, decision: decisionNote });
            const next = appendAudienceTestHistory(latest, entry);
            localStorage.setItem(audienceTestHistoryKey, JSON.stringify(next));
            setHistory(next);
            setDecisionNote("");
            setHistoryError("");
        }
        catch (issue) {
            console.error("Audience test history save failed", { type: issue instanceof Error ? issue.name : "Unknown" });
            setHistoryError(issue instanceof Error ? issue.message : "Test history was not saved.");
        }
    }
    function removeHistory(id: string) {
        try {
            const saved = localStorage.getItem(audienceTestHistoryKey);
            const latest = saved === null ? [] : readAudienceTestHistory(JSON.parse(saved));
            const next = removeAudienceTestHistoryEntry(latest, id);
            localStorage.setItem(audienceTestHistoryKey, JSON.stringify(next));
            setHistory(next);
            setHistoryError("");
            setConfirmHistoryRemoval("");
        }
        catch (issue) {
            console.error("Audience test history removal failed", { type: issue instanceof Error ? issue.name : "Unknown" });
            setHistoryError(issue instanceof Error ? issue.message : "Test history was not removed.");
        }
    }
    async function refreshResults() {
        setPending(true);
        setError("");
        setResults(null);
        try {
            const response = await loadTestResults(plan, mappings, { since, until });
            if (response.status === "error")
                setError(response.message);
            else {
                setResults({ rows: response.data, signature, checkedAt: new Date().toISOString() });
                setMessage("Fresh read-only results loaded. Mapped audiences and creative parity require inspection before drawing conclusions.");
            }
        }
        catch {
            setError("Results could not reach the server. No partial leaderboard is shown.");
        }
        finally {
            setPending(false);
        }
    }
    return <div className="audience-lab">
    <DraftRecovery storageKey="poshakh-audience-recovery-v1" account={plan.account} value={plan} scopeNote="Recovers the applied audience plan, not un-applied product recommendations, search inputs or result mappings." validate={independentLabPlan} paused={pending} onResume={loaded => {
            setPlan(loaded);
            setTheme(loaded.cells?.find(cell => cell.themeId !== "broad")?.key ?? "");
            setRecommendationRevision(current => current + 1);
            setFound(null);
            setMappings({});
            setResults(null);
            setError("");
            setMessage("Recovery draft resumed locally. Verify targeting and assets before use.");
        }}/>
    {benchmark && <section className="notice">
      <h3>Existing-ad benchmark ready for review</h3>
      <p>{benchmark.reference?.source} · Reference CPA {money(benchmark.reference?.cpa ?? historicalCpa)}.</p>
      <p className="fine">Applying replaces this local plan with the reviewed benchmark draft, including its selected creative note and CPA reference. Existing stored plan is untouched until Save. Source account creative IDs do not transfer across accounts; products, targeting and live budgets are not copied.</p>
      <button type="button" onClick={() => {
                const loaded = independentLabPlan(benchmark);
                setPlan(loaded);
                setTheme(loaded.cells?.find(cell => cell.themeId !== "broad")?.key ?? "");
                setRecommendationRevision(current => current + 1);
                setFound(null);
                setMappings({});
                setResults(null);
                setError("");
                setMessage("Existing-ad evidence applied locally. Review products and creative compatibility, then save explicitly.");
                onBenchmarkUsed?.();
            }}>Apply reviewed benchmark draft</button>
    </section>}
    <section className="lab-hero">
      <h1>Plan a new test</h1>
      <p>Plan three products and a staged test. Paused creation has a separate review; activation is never automatic.</p>
      <details><summary>Current plan summary</summary>
      <div className="lab-summary" aria-label="Proposed test summary">
        <div><small>Proposed account</small><strong>{plan.account === "1556543769812764" ? "PoshakhINR" : "Source account 9868"}</strong></div>
        <div><small>Planned / current batch</small><strong>10 cells / {test?.activeCells.length ?? 0} selected</strong></div>
        <div><small>Proposed daily total</small><strong>{test ? money(test.daily) : "Needs correction"}</strong></div>
        <div><small>Detailed signals</small><strong>{test ? `${test.cells.filter(cell => !cell.broad && cell.interests.length).length} cells selected` : "Invalid plan"}</strong><small>Availability must be rechecked</small></div>
      </div>
      </details>
    </section>
    <details className="step-picker" ref={stepPicker}>
      <summary>Step {step + 1} of 4<span>Change step</span></summary>
    <nav className="lab-steps" aria-label="Audience test steps">
      {stepLabels.map((label, index) => <button key={label} type="button" aria-current={step === index ? "step" : undefined} onClick={() => { if (stepPicker.current)
            stepPicker.current.open = false; setStep(index); }}><span>{index + 1}</span>{label}</button>)}
    </nav>
    </details>
    <header className="guided-heading">
      <h2 tabIndex={-1} ref={heading}>{stepLabels[step]}</h2><p>{stepHelp[step]}</p></header>
    {message && <p role="status" className="notice lab-feedback">{message}</p>}
    {error && <p role="alert" className="error lab-feedback">{error}</p>}
    <div className="lab-panel" hidden={step !== 0} aria-label="Products and recommendations">
    <ProductRecommendations key={recommendationRevision} plan={plan} onApply={next => {
            setPlan(next);
            setMappings({});
            setFound(null);
            setResults(null);
            setTheme("cell-2");
            setError("");
            setStep(1);
            setMessage("Product-led audience cells applied locally. Save explicitly; nothing launched.");
        }} onSearch={(key, term, type) => {
            setTheme(key);
            setQuery(term);
            setSearchType(type);
            setFound(null);
            setStep(1);
            setMessage("Product-specific search prepared. Click Search detailed targeting to verify available options.");
        }}/>
    <details className="card">
      <summary>Current plan: account, exact products &amp; creative notes</summary>
      <div className="planner-fields">
        <label>Proposed account<select value={plan.account} disabled={pending} onChange={event => {
            update({ account: event.target.value, interests: {}, cells: plan.cells?.map(cell => ({ ...cell, interests: [] })) });
            setFound(null);
            setMappings({});
        }}><option value="1556543769812764">PoshakhINR (2764)</option><option value="3802939053359868">Source account (9868)</option></select></label>
      </div>
      <p className="fine">India, website Purchase, identical placements/schedule/attribution, one daily budget per ad set and no campaign-budget redistribution are proposed controls. Default ages 25-54 and all genders are exploratory, not proven winners. Each cell below can differ. Changing age, gender and theme together tests a combined strategy; it cannot tell you which individual attribute caused a difference.</p>
      <div className="two-column">{plan.products.map((product, index) => <div key={index}>
        <label>Product {index + 1} - name / exact SKU<input maxLength={300} value={product} onChange={event => update({ products: plan.products.map((item, slot) => slot === index ? event.target.value : item) })}/></label>
        <label>Shared creative for product {index + 1}<input maxLength={300} value={plan.creatives[index]} onChange={event => update({ creatives: plan.creatives.map((item, slot) => slot === index ? event.target.value : item) })}/></label>
      </div>)}</div>
      <p className="fine">Suggested product names come from earlier demand screening, not live stock or catalog eligibility. Exact SKUs, inventory, margins, destination links and all three creatives still need review. The third product and creative are not selected automatically. Keep the same three-product offer in every cell; this finds a blended audience, not each product's individual best audience.</p>
    </details>
    </div>
    <div className="lab-panel" hidden={step !== 1} aria-label="Audience configuration">
    <section className="card">
      <div className="section-top"><h2>Your ten planned audience cells</h2><span className="badge">{audienceThemes.length} available directions</span></div>
      <p>Select the audience cells for this batch. The remaining planned cells are later rounds, not active proposals. Selected signals are planning inputs, not verified delivery eligibility.</p>
      <div className="lab-batch" aria-label="Select cells in this test batch">
        {plan.cells?.map(cell => <label key={cell.key}>
          <input type="checkbox" checked={(plan.activeBatchKeys ?? plan.cells?.map(item => item.key) ?? []).includes(cell.key)} disabled={pending || ((plan.activeBatchKeys ?? plan.cells?.map(item => item.key) ?? []).includes(cell.key) &&
                (plan.activeBatchKeys ?? plan.cells?.map(item => item.key) ?? []).length === 1)} onChange={event => {
                const keys = plan.activeBatchKeys ?? plan.cells?.map(item => item.key) ?? [];
                update({ activeBatchKeys: event.target.checked ? [...keys, cell.key] : keys.filter(key => key !== cell.key) });
                setResults(null);
            }}/>
          {cell.name}
        </label>)}
      </div>
      <details className="advanced-details"><summary>Understand interests, demographics &amp; behaviour</summary>
      <p>Actor/brand affinity, luxury, holidays and travel behaviours are hypotheses, not evidence of wealth, intent or purchasing. Celebrity names are examples, not endorsements or guaranteed targeting options. Availability varies by account, country and Meta policy.</p></details>
      <details><summary>Browse all {audienceThemes.length} audience directions</summary>
        <ul>{audienceThemes.map(item => <li key={item.id}><strong>{item.name}</strong>: {item.reason}</li>)}</ul>
      </details>
      <div className="lab-cell-list">{plan.cells?.map((cell, index) => <details className="lab-cell" key={cell.key}>
        <summary><span className="lab-cell-number">{index + 1}</span><span><strong>{cell.name}</strong><small>India · {cell.age.min}-{cell.age.max === 65 ? "65+" : cell.age.max} · {cell.gender}</small></span>
          <span className={`badge ${cell.themeId !== "broad" && !cell.interests.length ? "warning" : ""}`}>{cell.themeId === "broad" ? "Broad control" : `${cell.interests.length} signals selected`}</span></summary>
        <div className="lab-cell-body">
        <label>Cell {index + 1} name<input maxLength={150} value={cell.name} onChange={event => updateCell(cell.key, { name: event.target.value })}/></label>
        <label>Cell {index + 1} audience direction<select value={cell.themeId} disabled={pending} onChange={event => {
                const item = audienceThemes.find(item => item.id === event.target.value);
                if (item) {
                    updateCell(cell.key, { themeId: item.id, name: item.name, hypothesis: item.reason, interests: [] });
                    setFound(null);
                }
            }}>{audienceThemes.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label>
        <div className="planner-fields">
          <label>Cell {index + 1} minimum age<input type="number" min="18" max="65" value={cell.age.min} onChange={event => updateCell(cell.key, { age: { ...cell.age, min: Number(event.target.value) } })}/></label>
          <label>Cell {index + 1} maximum age (65+)<input type="number" min="18" max="65" value={cell.age.max} onChange={event => updateCell(cell.key, { age: { ...cell.age, max: Number(event.target.value) } })}/></label>
          <label>Cell {index + 1} gender<select value={cell.gender} onChange={event => {
                const gender = event.target.value;
                if (gender === "all" || gender === "women" || gender === "men")
                    updateCell(cell.key, { gender });
            }}><option value="all">All genders</option><option value="women">Women</option><option value="men">Men</option></select></label>
        </div>
        <label>Cell {index + 1} hypothesis / demographic rationale<textarea maxLength={1000} value={cell.hypothesis} onChange={event => updateCell(cell.key, { hypothesis: event.target.value })}/></label>
        <label>Cell {index + 1} creative note<select value={cell.creative ?? plan.creatives[0]} onChange={event => updateCell(cell.key, { creative: event.target.value })}>
          {plan.creatives.map((creative, slot) => <option key={`${slot}-${creative}`} value={creative}>{creative}</option>)}
        </select></label>
        <p className="fine">Rationale is a planning note, not applied targeting. No demographic or purchase-efficiency evidence currently proves this combination.</p>
        {cell.themeId === "broad" ? <p>Broad control - no detailed signals.</p> : <>
          <p>{cell.interests.length ? cell.interests.map(item => `${item.name} [${item.type ?? "interests"}]`).join(" OR ") : "No Meta options selected - unverified."}</p>
          <button type="button" className="secondary" disabled={pending} onClick={() => {
                    setTheme(cell.key);
                    setQuery(audienceThemes.find(item => item.id === cell.themeId)?.query ?? "");
                    setSearchType(cell.themeId === "travel" || cell.themeId === "engaged" ? "behaviors" :
                        cell.themeId === "designers" ? "work_positions" : cell.themeId === "graduates" ? "education_statuses" :
                            cell.themeId === "events" ? "life_events" : "interests");
                    setFound(null);
                }}>Prepare search for ad set {index + 1}</button>{" "}
          <button type="button" className="text-button" onClick={() => updateCell(cell.key, { interests: [] })}>Clear cell {index + 1} signals</button>
        </>}
        </div>
      </details>)}</div>
      <div className="lab-search">
      <h3>Verify detailed targeting with Meta</h3>
      <div className="planner-fields">
        <label>Assign search to ad set<select value={theme} disabled={pending} onChange={event => { setTheme(event.target.value); setFound(null); }}>
          {plan.cells?.filter(cell => cell.themeId !== "broad").map(cell => <option key={cell.key} value={cell.key}>{cell.name} ({cell.key})</option>)}</select></label>
        <label>Detailed-targeting category<select value={searchType} disabled={pending} onChange={event => {
            const selected = targetingTypes.find(item => item === event.target.value);
            if (selected) {
                setSearchType(selected);
                setFound(null);
            }
        }}>{targetingTypes.map(type => <option key={type} value={type}>{type.replaceAll("_", " ")}</option>)}</select></label>
        <label>Search phrase<input value={query} minLength={2} maxLength={80} disabled={pending} onChange={event => { setQuery(event.target.value); setFound(null); }}/></label>
      </div>
      <button type="button" disabled={pending || query.trim().length < 2 || !plan.cells?.some(cell => cell.key === theme && cell.themeId !== "broad")} onClick={lookup}>{pending ? "Checking..." : "Search detailed targeting - read only"}</button>
      {found && found.account === plan.account && <div>
        <p>First {found.items.length} returned matches for "{found.query}". This is a search shortlist, not all available interests or a reach estimate.</p>
        {!found.items.length && <p className="notice">No matching interests returned. Try another relevant phrase; do not invent an interest ID.</p>}
        {found.items.map(interest => {
                const selected = plan.cells?.find(cell => cell.key === found.theme)?.interests ?? [], checked = selected.some(item => item.id === interest.id && item.type === interest.type);
                return <label key={`${interest.type}:${interest.id}`} className="creation-confirm"><input type="checkbox" checked={checked} disabled={pending || (!checked && selected.length >= 5)} onChange={event => updateCell(found.theme, { interests: event.target.checked ? [...selected, interest] :
                            selected.filter(item => !(item.id === interest.id && item.type === interest.type)) })}/>
            <span>{interest.name} (ID {interest.id}, {interest.type})<br /><span className="fine">{interest.path?.join(" > ")} {interest.description}</span></span></label>;
            })}
      </div>}
      <p className="fine">Up to five typed options per cell, intended as OR signals, not AND narrowing. Age and gender are separate proposed constraints; Meta may treat these as suggestions depending on the delivery setup. Saved selections are not fresh eligibility checks. A travel interest is not a frequent-traveller behaviour; a luxury interest is not an income demographic. No income or sensitive-trait inference is made.</p>
      </div>
    </section>
    </div>
    <div className="lab-panel" hidden={step !== 2} aria-label="Budget and test review">
    <details className="advanced-details"><summary>Optional: learn from other brands and plan an original test</summary>
    <CompetitorTests key={plan.account} account={plan.account} onApply={brief => {
            update({ creatives: [brief, plan.creatives[1]!, plan.creatives[2]!],
                cells: plan.cells?.map(cell => cell.creative === plan.creatives[0] ? { ...cell, creative: brief } : cell) });
            setResults(null);
            setMessage("Original test brief applied to creative note 1 and matching cells. Review it, choose real assets, then save explicitly. Nothing launched.");
        }}/>
    </details>
    <section className="card">
      <h2>Budget & test blueprint</h2>
      <div className="planner-fields">
        <label>What will this batch compare?<select value={plan.testVariable ?? "audience"} onChange={event => {
            const value = event.target.value;
            if (value === "audience" || value === "age" || value === "creative" || value === "value-rule") {
                update({ testVariable: value });
                setResults(null);
            }
        }}>
          <option value="audience">Audience</option><option value="age">Age band</option>
          <option value="creative">Creative note</option><option value="value-rule">Value rule (unsupported)</option>
        </select></label>
        <label>Proposed total daily budget (INR)<input type="number" min="1" step="1" value={plan.daily} onChange={event => update({ daily: event.target.value })}/></label>
        <label>Test days<input type="number" min="1" max="90" value={plan.days} onChange={event => update({ days: event.target.value })}/></label>
        <label>Break-even purchase ROAS (optional)<input type="number" min="0.01" step="0.01" value={plan.breakEvenRoas} onChange={event => update({ breakEvenRoas: event.target.value })}/></label>
      </div>
      {testDesign && <p className={testDesign.ready ? "notice" : "error"}>{testDesign.message}</p>}
      {plan.testVariable === "value-rule" && <section className="notice">
        <h3>Value-rule experiments: eligibility first</h3>
        <p>Not supported by this workflow. No rule IDs, multipliers or value-based targeting will be submitted.</p>
        <p>A later matched comparison needs verified account/API eligibility and a justified business-value hypothesis.
          Keep audience, age, gender, products, creatives, budget, schedule, Purchase event and attribution identical;
          vary only one approved rule, with an untreated control. Record the rule definition, expected value rationale,
          overlap limitations, review threshold and Poshakh CPA/ROAS/purchases before approval.</p>
        <p>Until those prerequisites and a separate rule review exist, use audience, age or creative tests with value rules off.
          Parallel ad sets are not randomized proof of lift.</p>
      </section>}
      <p className="fine">The selected daily budget is divided among the current batch only. Future batches are not included in this period's exposure. An age or creative comparison must use identical settings except for that one variable.</p>
      <details className="advanced-details"><summary>Advanced: evidence threshold &amp; budget model</summary>
        <label>Screening purchases per cell<input type="number" min="1" max="1000" value={plan.targetPurchases} onChange={event => update({ targetPurchases: event.target.value })}/></label>
        <p className="fine">The threshold and constant historical cost-per-purchase model are illustrations, not statistical significance or a purchase forecast.</p>
      </details>
      {validation && <p className="error" role="alert">{validation}</p>}
      {test && <>
        <ChangeReview planning title="Review the audience test plan" rows={[
                { label: "Account", value: `Account ending ${plan.account.slice(-4)} (ID ${plan.account})` },
                { label: "Products", value: plan.products.join(" / ") },
                { label: "Creatives", value: plan.creatives.join(" / ") },
                { label: "Audience", value: `${test.activeCells.length} of ${test.cells.length} planned India cells in this batch; test variable: ${plan.testVariable ?? "audience"}. Review ages, gender, signals and creative notes below; no value rules.` },
                { label: "Budget", value: `${money(test.perCellDaily)}/day per active cell, ${money(test.allocatedDaily)}/day allocated to this batch. ${money(test.nominalTotal)} nominal batch exposure, not a cap.` },
                { label: "Dates", value: `${plan.days} proposed days. No launch start/end schedule selected or submitted.` },
                { label: "Exact change", value: "This summary changes nothing in Meta. The separate paused-creation review below freezes exact assets and dates before explicit approval." }
            ]} consequence="Saving changes this browser's plan only. Paused creation needs reviewed assets, an exact schedule and total-budget approval. Activation is not available in this lab."/>
        <details className="advanced-details"><summary>Advanced: historical cost model and arithmetic</summary>
        <dl className="planner-totals">
          <div><dt>Active batch / planned cells / products</dt><dd>{test.activeCells.length} / {test.cells.length} / 3</dd></div>
          <div><dt>Daily budget per ad set</dt><dd>{money(test.perCellDaily)}</dd></div>
          <div><dt>Current batch nominal exposure, not a cap</dt><dd>{money(test.nominalTotal)}</dd></div>
          <div><dt>All planned cells at this per-cell budget/day</dt><dd>{money(test.plannedDailyIfSimultaneous)}</dd></div>
          <div><dt>Modeled purchases per cell</dt><dd>{test.modeledPurchasesPerCell.toFixed(1)}</dd></div>
          <div><dt>Modeled days to {plan.targetPurchases} purchases/cell</dt><dd>{test.modeledDaysToTarget.toFixed(1)}</dd></div>
          <div><dt>Modeled daily budget for that target</dt><dd>{money(test.requiredDaily)}</dd></div>
        </dl>
        <p>Historical reference: {plan.reference ? `${plan.reference.source}, ${plan.reference.period.since} to ${plan.reference.period.until}` :
                "Pichwai V1, 23 purchases / INR 30,607.80 spend, 15 October-13 November 2026"}: <strong>{money(plan.reference?.cpa ?? historicalCpa)} CPA</strong>.
          {" "}{plan.reference?.attribution ?? "Source reporting used 7-day click / 1-day view"}. This is one ad in another context, not an account-wide or interest-specific forecast.</p>
        {plan.reference && <button type="button" className="secondary" onClick={() => update({ reference: undefined })}>Restore original Pichwai CPA reference</button>}
        <p className="notice">At the reference CPA, ten cells need approximately <strong>{money(test.screeningDaily)}/day</strong> for five purchases each over {plan.days} days, or <strong>{money(test.requiredDaily)}/day</strong> for {plan.targetPurchases} each. Ten purchases is a directional screening threshold, not statistical significance or proof of scalable profitability.</p>
        <p className="fine">Budget illustration assumes unchanged CPA, full spending and even allocation. Actual costs, conversion delays, attribution, inventory and audience overlap differ. More spend cannot guarantee faster reliable answers. All proposed ad sets share no automated budget control; daily budgets are not strict caps. Unallocated rounding remainder: {money(test.daily - test.allocatedDaily)}/day.</p>
        </details>
        {test.modeledPurchasesPerCell < Number(plan.targetPurchases) && <p className="notice">This budget is thin for ten simultaneous cells. At INR 5,000/day, prefer staged tests with fewer active cells or a longer window over declaring a winner from one or two sales.</p>}
        <details className="advanced-details"><summary>Review the full ten-ad-set blueprint</summary>
        <div className="lab-table"><table><thead><tr><th>Cell / age</th><th>Proposed interest signals</th><th>Daily budget</th></tr></thead><tbody>
          {test.cells.map(cell => <tr key={cell.key}><td>{cell.name}<br /><span className="fine">Ages {cell.age.min}-{cell.age.max === 65 ? "65+" : cell.age.max} / {cell.gender}<br />Same products 1, 2, 3</span></td>
            <td>{cell.broad ? "None - broad control" : cell.interests.length ? cell.interests.map(interest => `${interest.name} [${interest.type ?? "interests"}]`).join(" OR ") : "Unresolved - search and select real options"}</td>
            <td>{money(test.perCellDaily)}</td></tr>)}
        </tbody></table></div>
        </details>
        <p className="notice">{test.unresolved} interest-based cells still need selected Meta options. All cells also require creative/stock/tracking review. Paused creation below does not approve any spending.</p>
      </>}
    </section>
    <section className="card lab-launch-checklist">
      <h3>What still needs to happen before launch?</h3>
      <ul><li>Confirm exact products, stock, margins and the three creatives.</li>
        <li>Verify Meta targeting options, expansion settings, tracking and test controls.</li>
        <li>Approve the total budget and whether it replaces or adds to existing spending.</li>
        <li>Prepare the separate exact-asset review below. Create PAUSED only after approval, then inspect actual inventory with a fresh pre-activation review.</li>
        <li>Obtain new exact-scope spending approval outside this lab before any activation.</li></ul>
      <p className="fine">More budget cannot guarantee a fast or scalable winner. Interest signals may expand; equal ad-set budgets are not a randomized A/B test.</p>
    </section>
    <AudienceLaunchReview plan={plan} onMap={next => {
            setMappings(next);
            setResults(null);
            setStep(3);
            setMessage("Verified created ad-set IDs copied into results. Choose completed reporting dates, then load evidence.");
        }}/>
    </div>
    <div className="lab-panel" hidden={step !== 3} aria-label="Results and next steps">
    <section className="card">
      <h2>Compare actual results</h2>
      <MetricHelp attribution="7-day click website-purchase attribution (not the historical reference's 1-day-view window)"/>
      <p>This planner has not created any test ad sets. If you have existing tests, enter their IDs below. Unmapped ad sets are untested, not zero-performing.</p>
      <details className="advanced-details"><summary>1. Map existing test ad sets</summary>
        <div className="planner-fields">{test?.cells.map(cell => <label key={cell.key}>Meta ad-set ID for {cell.name}
          <input value={mappings[cell.key] ?? ""} inputMode="numeric" onChange={event => setMappings(current => ({ ...current, [cell.key]: event.target.value }))}/>
        </label>)}</div>
      </details>
      <h3>2. Choose reporting dates</h3>
      <div className="planner-fields">
        <label>Reporting start<input type="date" value={since} onChange={event => setSince(event.target.value)}/></label>
        <label>Reporting end (completed UTC-calendar date)<input type="date" value={until} onChange={event => setUntil(event.target.value)}/></label>
      </div>
      <button type="button" disabled={pending || !test || !since || !until} onClick={refreshResults}>Load mapped ad-set results - read only</button>
      <p className="fine">Same reporting dates, 7-day-click website purchases, impression-date reporting; Asia/Kolkata account timezone applies. This differs from the historical budget reference's 7-day-click / 1-day-view window. Values are Meta-attributed, not reconciled net Shopify profit. Missing/zero purchases may reflect broken tracking. Attribution can mature after this window. A failed read clears the leaderboard rather than showing partial success.</p>
      {results && !currentResults && <p className="notice">Plan, mappings or dates changed. Refresh results before comparing.</p>}
      {results && currentResults && <div>
        <p>Mapped cells: {currentResults.length}/10. All other cells remain untested. Ranking is directional, not a causal or statistically significant winner.</p>
          <p className="fine">Read at {new Date(results.checkedAt).toLocaleString()}. Period {since} to {until}; 7-day-click website-purchase attribution, impression dates, Asia/Kolkata account time. Missing rows/actions are unavailable, not zero; low purchase counts and attribution delay limit comparison.</p>
          <div className="lab-table"><table><thead><tr><th>Ad set</th><th>{metricGuide.spend.label}</th><th>{metricGuide.purchases.label}</th><th>{metricGuide.roas.label}</th><th>{metricGuide.cpa.label}</th><th>Evidence</th></tr></thead><tbody>
            {ranked.map(row => <tr key={row.id}><td>{row.name}<br />{test?.cells.find(cell => cell.key === row.key)?.name}<ObjectDetails account={plan.account} adset={row.id}/></td>
              <td>{row.spend === null ? "Unavailable" : money(row.spend)}</td><td>{row.purchases ?? "Unavailable"}</td><td>{row.roas === null ? "N/A" : `${row.roas.toFixed(2)}x`}</td>
              <td>{row.cpa === null ? "N/A" : money(row.cpa)}</td><td>{row.evidence}</td></tr>)}
        </tbody></table></div>
        {ranked.map(row => <details key={row.id}><summary>Inspect actual settings: {row.name}</summary>
          <p>Campaign {row.campaign}. Actual ad-set daily budget: {row.dailyBudget === null ? "Not returned - budget parity unverified" : money(row.dailyBudget)}. Optimisation: {row.optimization}. Configured attribution: {row.attribution}.</p>
          <pre style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>{row.targeting}</pre>
        </details>)}
        <p className="notice">Mappings are operator-supplied. Actual targeting, expansion, age/gender controls, creatives, products, placements, schedule and value-rule parity are not automatically certified. Inspect these in Ads Manager before interpreting differences. Highest observed ROAS alone does not establish a scalable audience.</p>
      </div>}
    </section>
    <section className="card" aria-labelledby="test-history-title">
      <h2 id="test-history-title">Test history on this device</h2>
      <p>Save a read-only snapshot of this comparison, including the reporting window, plan settings, observed results and your decision note. It stays in this browser and is not synced.</p>
      {historyError && <p className="error" role="alert">{historyError}</p>}
      {!historyReady && !historyError && <p role="status">Loading saved history…</p>}
      {historyReady && <div>
        {results && currentResults && <div className="planner-fields">
          <label>What decision did this run inform?
            <textarea maxLength={1000} value={decisionNote} onChange={event => setDecisionNote(event.target.value)}/>
          </label>
          <button type="button" disabled={!decisionNote.trim() || !!historyError} onClick={saveHistory}>Save this results snapshot</button>
        </div>}
        {!results && <p className="fine">Load mapped ad-set results to save a history snapshot.</p>}
        {history.length === 0 ? <p>No test runs saved on this device yet.</p> :
                <div className="history-list">{history.slice().reverse().map(entry => <article className="history-entry" key={entry.id}>
            <h3>{entry.period.since} to {entry.period.until} · {entry.variable} test</h3>
            <p>Saved {new Date(entry.savedAt).toLocaleString()} · Account ending {entry.account.slice(-4)} · {entry.results.length} mapped cell{entry.results.length === 1 ? "" : "s"}</p>
            <p>{entry.decision}</p>
            <details><summary>Review saved settings and evidence</summary>
              <p>{entry.plan.products.join(" / ")} · {entry.plan.creatives.join(" / ")} · {entry.plan.days} proposed days · {money(entry.plan.daily)}/day batch budget · {entry.plan.targetPurchases} screening purchases/cell</p>
              <ul>{entry.results.map(row => <li key={row.key}>{row.name}: spend {row.spend === null ? "unavailable" : money(row.spend)}, purchases {row.purchases ?? "unavailable"}, ROAS {row.roas === null ? "unavailable" : `${row.roas.toFixed(2)}x`} ({row.evidence}).</li>)}</ul>
              <p className="fine">Results were read {new Date(entry.checkedAt).toLocaleString()}. Settings and Meta-returned targeting/attribution are saved as evidence, not proof of test parity.</p>
            </details>
            {confirmHistoryRemoval === entry.id
                            ? <div><p className="notice">Remove this saved snapshot from this browser? This cannot be undone.</p>
                <button type="button" className="secondary" onClick={() => removeHistory(entry.id)}>Confirm remove snapshot</button>{" "}
                <button type="button" className="secondary" onClick={() => setConfirmHistoryRemoval("")}>Cancel</button></div>
                            : <button type="button" className="secondary" onClick={() => setConfirmHistoryRemoval(entry.id)}>Remove saved snapshot</button>}
          </article>)}</div>}
        <p className="fine">History is browser-local, limited to 30 runs, and may be cleared with browser data. It is not a backup or a source of live results.</p>
      </div>}
    </section>
    <details className="card">
      <summary>Later: value rules &amp; creative testing</summary>
      <p><strong>Round one: value rules OFF in every cell.</strong> They adjust bids toward segments you value more; they are not interest targeting. We do not have evidence to justify a segment bid uplift. Later compare an otherwise identical winner with versus without an evidence-backed rule. No rules are created here.</p>
      <p>Next, test new creative concepts against the strongest repeatable audience strategy. Do not mix a new audience, offer, creative and bid rule in one test. To judge scaling, require verified tracking, break-even economics, enough purchases, stable CPA/ROAS over more than one window, sufficient stock and room to increase reach without excessive frequency. Incremental budget tests need separate approval.</p>
      <p className="fine">Age/gender evidence is limited: women 25-34 had 19 purchases at about 0.99x ROAS; women 18-24 had six at about 3.33x. Neither proves which interest-age combination will win. Region delivery spend is not regional profitability.</p>
    </details>
    </div>
    <div className="lab-footer card">
      <div><button type="button" className="secondary" disabled={!test || pending} onClick={() => storage("save")}>Save plan on this device</button>{" "}
        <button type="button" className="secondary" disabled={pending} onClick={() => storage("load")}>Load saved plan</button></div>
      <div className="lab-step-controls">
        {step > 0 && <button type="button" className="secondary" onClick={() => setStep(current => current - 1)}>Back</button>}
        {step > 0 && step < 3 && <button type="button" onClick={() => setStep(current => current + 1)}>Next: {stepLabels[step + 1]}</button>}
        {step === 3 && <Link className="button" href="/ads/create" prefetch={false}>View campaign setup limits</Link>}
      </div>
      <p className="fine">Plan only, stored in this browser after sign-out; not mappings or results. Not synced or backed up. No credentials or customer information. Saving or moving between steps is not launch approval.</p>
    </div>
  </div>;
}
