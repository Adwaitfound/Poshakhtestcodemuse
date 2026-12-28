"use client";
import { useActionState } from "@/ads/use-action-state";
import { useEffect,useMemo,useState } from "react";
import { percentChange,totalCreativeMetrics,type CreativeDay } from "../lib/creative-trends";
import CreativePreview from "./explorer/creative-preview";
import type { InsightsState } from "./insights-actions";
import { loadCreativeEvidence } from "./insights-actions";
import ObjectDetails from "./object-details";
type Tags = {
    product: string;
    format: string;
    hook: string;
    offer: string;
    concept: string;
};
const emptyTags: Tags = { product: "", format: "", hook: "", offer: "", concept: "" };
const tagsKey = "poshakh-creative-tags-v1";
const fields: (keyof Tags)[] = ["product", "format", "hook", "offer", "concept"];
function money(value: number, currency = "INR") {
    try {
        return new Intl.NumberFormat("en-IN", { style: "currency", currency, maximumFractionDigits: 2 }).format(value);
    }
    catch {
        return `${currency} ${value.toFixed(2)}`;
    }
}
function compare(current: number | null, previous: number | null) {
    if (current === null || previous === null)
        return "Unavailable; missing metrics are not zero.";
    const change = percentChange(current, previous);
    return change === null ? `${current.toLocaleString("en-IN")} vs ${previous.toLocaleString("en-IN")}; prior value was zero, so percentage change is unavailable.` :
        `${change > 0 ? "+" : ""}${change.toFixed(1)}% vs preceding period.`;
}
function aggregate(rows: CreativeDay[], since: string, until: string) {
    return totalCreativeMetrics(rows.filter(row => row.date >= since && row.date <= until));
}
function shift(date: string, days: number) {
    const value = new Date(`${date}T00:00:00Z`);
    value.setUTCDate(value.getUTCDate() + days);
    return value.toISOString().slice(0, 10);
}
type TrendField = "spend" | "purchases" | "value" | "roas" | "cpa";
function dailyValue(row: CreativeDay, field: TrendField): number | null {
    if (field === "roas")
        return row.value === null || row.spend === 0 ? null : row.value / row.spend;
    if (field === "cpa")
        return row.purchases === null || row.purchases === 0 ? null : row.spend / row.purchases;
    if (field === "spend")
        return row.spend;
    if (field === "purchases")
        return row.purchases;
    return row.value;
}
function trendLabel(value: number, field: TrendField, currency: string) {
    if (field === "roas")
        return `${value.toFixed(2)}×`;
    if (field === "cpa")
        return money(value, currency);
    if (field === "spend" || field === "value")
        return money(value, currency);
    return value.toLocaleString("en-IN");
}
function Trend({ rows, field, label, period, currency = "INR" }: {
    rows: CreativeDay[];
    field: TrendField;
    label: string;
    period?: {
        since: string;
        until: string;
    };
    currency?: string;
}) {
    const byDate = new Map(rows.map(row => [row.date, dailyValue(row, field)]));
    const values = period ? Array.from({ length: Math.round((Date.parse(`${period.until}T00:00:00Z`) - Date.parse(`${period.since}T00:00:00Z`)) / 86400000) + 1 }, (_, index) => {
        const date = shift(period.since, index);
        return { date, value: byDate.get(date) ?? null };
    }) : rows.map(row => ({ date: row.date, value: dailyValue(row, field) }));
    const numeric = values.flatMap(item => item.value === null ? [] : [item.value]);
    if (!numeric.length)
        return <p className="fine">{label}: unavailable for returned dates; missing is not zero.</p>;
    const max = Math.max(...numeric, 1), width = 560, height = 72;
    const points = values.flatMap((item, index) => item.value === null ? [] : [{
            index,
            x: values.length < 2 ? width / 2 : (index / (values.length - 1)) * width,
            y: height - (item.value / max) * (height - 8), item
        }]);
    return <figure className="trend-chart">
    <figcaption>{label} · maximum {trendLabel(max, field, currency)}</figcaption>
    <svg viewBox={`0 0 ${width} ${height}`} role="img" aria-label={`${label} daily trend`}>
      {points.slice(1).filter((point, index) => point.index === points[index]!.index + 1).map((point, index) => <line key={`line-${point.item.date}`} x1={points[index]!.x} y1={points[index]!.y} x2={point.x} y2={point.y} stroke="currentColor" strokeWidth="3"/>)}
      {points.map(({ x, y, item }) => <circle key={item.date} cx={x} cy={y} r="3"><title>{item.date}: {item.value === null ? "Unavailable" : trendLabel(item.value, field, currency)}</title></circle>)}
    </svg>
    <small>{values[0]?.date} to {values.at(-1)?.date}; {values.length} calendar days. Missing dates and zero denominators are gaps, not zeros. Daily ratios are daily value/spend or spend/purchase; period ROAS and CPA use period totals.</small>
  </figure>;
}
export default function InsightsClient({ accounts, initialAccount, since, until }: {
    accounts: {
        id: string;
        name: string;
    }[];
    initialAccount: string;
    since: string;
    until: string;
}) {
    const [state, action, pending] = useActionState(loadCreativeEvidence, { status: "idle" } satisfies InsightsState);
    const [account, setAccount] = useState(initialAccount);
    const [search, setSearch] = useState("");
    const [tagFilter, setTagFilter] = useState("");
    const [tags, setTags] = useState<Record<string, Tags>>({});
    const [tagsReady, setTagsReady] = useState(false);
    const [tagError, setTagError] = useState("");
    const [visible, setVisible] = useState(25);
    const [variable, setVariable] = useState("creative");
    const [baseline, setBaseline] = useState("Keep the same product, audience, age, offer, budget and schedule.");
    const [concepts, setConcepts] = useState("Control\nConcept B");
    const report = state.status === "ready" && state.account === account ? state : null;
    const currentDays = report ? Math.round((Date.parse(`${report.period.until}T00:00:00Z`) - Date.parse(`${report.period.since}T00:00:00Z`)) / 86400000) + 1 : 0;
    const sourceAccount = report?.accountName ?? accounts.find(item => item.id === account)?.name ?? `Account ending ${account.slice(-4)}`;
    const currency = report?.currency ?? "INR";
    function loadTags() {
        try {
            const raw = localStorage.getItem(tagsKey);
            if (raw === null)
                setTags({});
            else {
                const parsed: unknown = JSON.parse(raw);
                if (!parsed || typeof parsed !== "object" || Array.isArray(parsed))
                    throw new Error("Saved tags are invalid.");
                const result: Record<string, Tags> = {};
                for (const [key, value] of Object.entries(parsed)) {
                    if (!/^\d{1,30}:\d{1,30}$/.test(key) || !value || typeof value !== "object" || fields.some(field => typeof (value as Record<string, unknown>)[field] !== "string" ||
                        ((value as Record<string, string>)[field] ?? "").length > 100))
                        throw new Error("Saved tags are invalid or too large.");
                    result[key] = Object.fromEntries(fields.map(field => [field, (value as Record<string, string>)[field]])) as Tags;
                }
                useEffect(() => { loadTags(); }, []);
                setTags(result);
            }
            setTagError("");
            setTagsReady(true);
        }
        catch (issue) {
            console.error("Creative tags read failed", { type: issue instanceof Error ? issue.name : "Unknown" });
            setTagError("Creative tags could not be read; they were not replaced. Check browser storage and retry.");
            setTagsReady(false);
        }
    }
    const sorted = useMemo(() => report ? report.rows.map(row => {
        const current = totalCreativeMetrics(row.days), previous = totalCreativeMetrics(row.previousDays);
        const itemTags = tags[`${account}:${row.creativeId ?? row.adId}`] ?? emptyTags;
        return { ...row, current, previous, itemTags };
    }).sort((a, b) => (b.current?.spend ?? 0) - (a.current?.spend ?? 0)) : [], [report, account, tags]);
    const matches = sorted.filter(row => `${row.adName} ${row.creativeName} ${row.campaignName} ${row.status} ${Object.values(row.itemTags).join(" ")}`.toLowerCase().includes(search.trim().toLowerCase()) &&
        (!tagFilter || Object.values(row.itemTags).some(value => value.toLowerCase().includes(tagFilter.toLowerCase()))));
    const alerts = report ? sorted.flatMap(row => {
        const current = row.current, previous = row.previous;
        const messages: string[] = [];
        if (row.status === "ACTIVE" && current?.spend && current.purchases === 0)
            messages.push(`Spend without reported purchases: ${money(current.spend, currency)} in selected dates. Verify tracking and the actual ad before changing delivery.`);
        if (current && previous && current.purchases !== null && previous.purchases !== null &&
            current.purchases >= 5 && previous.purchases >= 5 && current.roas !== null && previous.roas !== null &&
            percentChange(current.roas, previous.roas) !== null && percentChange(current.roas, previous.roas)! <= -25)
            messages.push(`ROAS is down at least 25% between comparable periods, with at least five attributed purchases in each. Review the underlying ads; this is not causal evidence.`);
        const recentEnd = report.period.until, recentStart = shift(recentEnd, -6);
        const gapStart = shift(recentEnd, -2);
        const lastReturned = row.days.some(day => day.date >= gapStart && day.date <= recentEnd);
        const earlierDelivery = row.days.some(day => day.date < gapStart && day.date >= recentStart && day.impressions > 0);
        if (row.status === "ACTIVE" && earlierDelivery && !lastReturned)
            messages.push("No daily row returned for the final three selected dates after earlier delivery. Check delivery; missing rows do not prove an outage.");
        if (current?.spend !== undefined && current.spend !== null && previous?.spend !== undefined && previous.spend !== null &&
            current.spend - previous.spend >= 1000 && percentChange(current.spend, previous.spend) !== null &&
            percentChange(current.spend, previous.spend)! >= 50)
            messages.push(`Spend is up at least 50% and ${money(1000, currency)} vs the preceding equal-length period. Check budgets and dates; no change is proposed.`);
        return messages.map(message => ({ id: row.adId, name: row.adName, creative: row.creativeName, message }));
    }) : [];
    function saveTag(key: string, value: Tags) {
        if (!tagsReady)
            return;
        try {
            const next = { ...tags, [key]: value };
            localStorage.setItem(tagsKey, JSON.stringify(next));
            setTags(next);
            setTagError("");
        }
        catch (issue) {
            console.error("Creative tag save failed", { type: issue instanceof Error ? issue.name : "Unknown" });
            setTagError("Creative tag was not saved. Check browser storage; existing tags remain unchanged.");
        }
    }
    return <main className="insights-page">
    <header className="page-heading"><div><p className="eyebrow">EVIDENCE / READ ONLY</p><h1>Creative insights</h1>
      <p className="muted">Compare reported results, inspect previews and tag your ideas. Results do not prove creative causality, profitability or future performance.</p></div></header>
    <section className="card">
      <h2>1. Choose account and dates</h2>
      <form action={action} className="insights-filters">
        <label>Ad account<select name="account" value={account} onChange={event => { setAccount(event.target.value); setVisible(25); }}>
          {accounts.map(item => <option key={item.id} value={item.id}>{item.name} · ending {item.id.slice(-4)}</option>)}
        </select></label>
        <label>Start date<input type="date" name="since" defaultValue={since} required/></label>
        <label>End date<input type="date" name="until" defaultValue={until} required/></label>
        <button type="submit" disabled={pending || !accounts.length}>{pending ? "Loading evidence…" : "Load creative evidence"}</button>
      </form>
      <p className="fine">Reads ad metadata and daily Meta insights for the selected range and the preceding equal-length range (up to 90 days each). Source: {sourceAccount}. Attribution: 7-day click / 1-day view, impression dates, account timezone. Checked {report ? new Date(report.checkedAt).toLocaleString() : "after a successful read"}.</p>
      {state.status === "error" && <p className="error" role="alert">{state.message}</p>}
      {report && <><p className="notice">Selected {report.period.since}–{report.period.until}; comparison {report.previous.since}–{report.previous.until}. Rows are returned by Meta, not a complete spend ledger. Missing daily rows/actions remain unknown, not zero. Reuse eligibility is unknown and must be checked in Meta.</p>
        <p><strong>{report.rows.length}</strong> ads returned. These are account-specific ad creatives; creative IDs are not portable across accounts.</p>
      </>}
    </section>
    {report && <>
      <section className="card">
        <h2>2. Daily account summary</h2>
        <p>Source: Meta account-level Insights, {report.account} / {sourceAccount}. Attribution: 7-day click / 1-day view; impression dates; account timezone. Read at {new Date(report.checkedAt).toLocaleString()}.</p>
        {(() => {
                const current = totalCreativeMetrics(report.accountDays), previous = totalCreativeMetrics(report.previousAccountDays);
                return <><dl className="account-metrics">
            <div><dt>Selected spend</dt><dd>{current ? money(current.spend) : "Unavailable"}</dd></div>
            <div><dt>Previous spend</dt><dd>{previous ? money(previous.spend) : "Unavailable"}</dd></div>
            <div><dt>Meta website purchases</dt><dd>{current?.purchases ?? "Unavailable"}</dd></div>
            <div><dt>ROAS from period totals</dt><dd>{current?.roas === null || current?.roas === undefined ? "Unavailable" : `${current.roas.toFixed(2)}×`}</dd></div>
          </dl>
          <p>Spend change: {compare(current?.spend ?? null, previous?.spend ?? null)} Purchase count change: {compare(current?.purchases ?? null, previous?.purchases ?? null)} Period ROAS change: {compare(current?.roas ?? null, previous?.roas ?? null)}</p>
          <p className="fine">Selected dates {report.period.since} to {report.period.until} ({report.accountDays.length}/{currentDays} daily rows); preceding equal-length dates {report.previous.since} to {report.previous.until} ({report.previousAccountDays.length}/{currentDays} daily rows). Missing rows/actions are not assumed zero. Period ROAS is total purchase value divided by total spend, never the mean of daily ROAS. Small purchase counts and attribution maturity limit comparisons.</p>
          <div className="trend-charts"><Trend rows={report.accountDays} field="spend" label="Account daily spend" period={report.period} currency={currency}/>
            <Trend rows={report.accountDays} field="purchases" label="Daily Meta-attributed website purchases" period={report.period} currency={currency}/>
            <Trend rows={report.accountDays} field="value" label="Daily Meta-attributed purchase value" period={report.period} currency={currency}/>
            <Trend rows={report.accountDays} field="cpa" label="Daily cost per Meta-attributed purchase" period={report.period} currency={currency}/>
            <Trend rows={report.accountDays} field="roas" label="Daily Meta-attributed purchase ROAS" period={report.period} currency={currency}/></div>
        </>;
            })()}
      </section>
      <section className="card" aria-label="Notification-only alerts inbox">
        <h2>3. Review signals</h2>
        <p>In-app, read-only signals from this report. Nothing is sent outside this page; no scheduled monitoring is running.</p>
        {!alerts.length ? <p>No configured signals from the loaded rows. This does not certify performance or tracking.</p> :
                <ul className="insight-alerts">{alerts.map((alert, index) => <li key={`${alert.id}-${index}`}><strong>{alert.name}</strong> · {alert.creative}<p>{alert.message}</p>
            <ObjectDetails account={account} ad={alert.id}/></li>)}</ul>}
        <details className="advanced-details"><summary>Signal thresholds and limitations</summary>
          <p>Signals use 50% and {money(1000, currency)} spend increase, 25% ROAS decline with at least five purchases in each window, or no rows on the last three selected dates after prior delivery. Thresholds indicate a review, not an abnormality or action. Dates, attribution delays, campaign changes and tracking may explain differences.</p>
        </details>
      </section>
      <section className="card">
        <h2>4. Creative library &amp; evidence</h2>
        <div className="insights-filters">
          <label>Search ads, creatives, campaign or tags<input type="search" value={search} onChange={event => { setSearch(event.target.value); setVisible(25); }}/></label>
          <label>Filter by tag<input type="search" value={tagFilter} onChange={event => { setTagFilter(event.target.value); setVisible(25); }}/></label>
        </div>
        <p className="fine">Sorted by selected-period spend. Each row is an ad, because several ads can use one creative. No winner is inferred from this ranking.</p>
        {!matches.length ? <p>No matching returned ads. Clear filters or load another account/date range.</p> :
                <div className="insight-creative-list">{matches.slice(0, visible).map(row => {
                        const key = `${account}:${row.creativeId ?? row.adId}`;
                        const recent = aggregate(row.days, shift(report.period.until, -6), report.period.until);
                        const previousRecent = aggregate(row.days, shift(report.period.until, -13), shift(report.period.until, -7));
                        const freqCurrent = row.days.filter(day => day.date >= shift(report.period.until, -6) && day.frequency !== null);
                        const freqPrior = row.days.filter(day => day.date >= shift(report.period.until, -13) && day.date <= shift(report.period.until, -7) && day.frequency !== null);
                        const peakCurrent = Math.max(0, ...freqCurrent.map(day => day.frequency!));
                        const peakPrior = Math.max(0, ...freqPrior.map(day => day.frequency!));
                        const frequencySignal = peakPrior > 0 && peakCurrent >= 2 && peakCurrent >= peakPrior + 0.5 &&
                            recent?.purchases !== null && recent?.purchases !== undefined && recent.purchases >= 5 &&
                            previousRecent?.purchases !== null && previousRecent?.purchases !== undefined && previousRecent.purchases >= 5 &&
                            recent.roas !== null && previousRecent.roas !== null && percentChange(recent.roas, previousRecent.roas) !== null &&
                            percentChange(recent.roas, previousRecent.roas)! <= -25;
                        return <article className="card insight-creative" key={row.adId}>
              <CreativePreview url={row.thumbnail} name={row.creativeName}/>
              <div><p className="eyebrow">{row.status.replaceAll("_", " ")} / {row.campaignName}</p>
                <h3>{row.creativeName}</h3><p>{row.adName}</p><p className="fine">Reuse eligibility: unknown. A returned creative record and preview are not an eligibility check.</p>
                <ObjectDetails account={account} ad={row.adId} campaign={row.campaignId} creative={row.creativeId ?? undefined}/>
                <dl className="account-metrics">
                  <div><dt>Selected spend</dt><dd>{row.current ? money(row.current.spend, currency) : "Unavailable"}</dd></div>
                  <div><dt>Previous spend</dt><dd>{row.previous ? money(row.previous.spend, currency) : "Unavailable"}</dd></div>
                  <div><dt>Website purchases (Meta)</dt><dd>{row.current?.purchases === null ? "Unavailable" : row.current?.purchases ?? "No row"}</dd></div>
                  <div><dt>Purchase ROAS</dt><dd>{row.current?.roas === null ? "Unavailable" : row.current?.roas === undefined ? "No row" : `${row.current.roas.toFixed(2)}×`}</dd></div>
                </dl>
                <p className="fine">Spend: {compare(row.current?.spend ?? null, row.previous?.spend ?? null)} Purchase count: {compare(row.current?.purchases ?? null, row.previous?.purchases ?? null)} ROAS: {compare(row.current?.roas ?? null, row.previous?.roas ?? null)}</p>
                {(row.current?.purchases !== null && row.current?.purchases !== undefined && row.current.purchases < 5) && <p className="notice">Fewer than five reported purchases in the selected window: evidence is especially limited. Even larger counts do not prove causality.</p>}
                <div className="trend-charts">
                  <Trend rows={row.days} field="spend" label="Daily ad spend" period={report.period} currency={currency}/>
                  <Trend rows={row.days} field="purchases" label="Daily Meta-attributed website purchases" period={report.period} currency={currency}/>
                  <Trend rows={row.days} field="value" label="Daily Meta-attributed purchase value" period={report.period} currency={currency}/>
                  <Trend rows={row.days} field="cpa" label="Daily cost per Meta-attributed purchase" period={report.period} currency={currency}/>
                  <Trend rows={row.days} field="roas" label="Daily Meta-attributed purchase ROAS" period={report.period} currency={currency}/>
                </div>
                <p className="fine">Rows available: {row.days.length}/{currentDays} selected days and {row.previousDays.length}/{currentDays} preceding days. Missing daily rows or actions are not zero. Period ROAS is total attributed value ÷ total spend; daily ratios are not averaged.</p>
                <p className="fine">Peak reported daily frequency: {freqCurrent.length ? peakCurrent.toFixed(2) : "unavailable"} recent, {freqPrior.length ? peakPrior.toFixed(2) : "unavailable"} preceding. Frequency is a review signal only; it does not prove fatigue.</p>
                {frequencySignal && <p className="notice">Possible fatigue review signal: higher peak daily frequency and lower reported ROAS in comparable seven-day windows with at least five purchases each. Check creative changes, audience, stock, seasonality and attribution before any decision.</p>}
                <details className="advanced-details"><summary>Tag product, format, hook, offer and concept</summary>
                  {!tagsReady && <button type="button" className="secondary" onClick={loadTags}>Read saved tags</button>}
                  <div className="planner-fields">{fields.map(field => <label key={field}>{field[0]!.toUpperCase() + field.slice(1)}
                    <input maxLength={100} value={tags[key]?.[field] ?? ""} onFocus={() => { if (!tagsReady)
                                loadTags(); }} onChange={event => {
                                    const next = { ...(tags[key] ?? emptyTags), [field]: event.target.value };
                                    setTags(current => ({ ...current, [key]: next }));
                                }}/></label>)}
                  </div>
                  <button type="button" className="secondary" disabled={!tagsReady} onClick={() => saveTag(key, tags[key] ?? emptyTags)}>Save tags on this device</button>
                  <p className="fine">Tags are operator-supplied, browser-local labels, not Meta facts. They do not establish which creative caused a purchase.</p>
                  {tagError && <p className="error" role="alert">{tagError}</p>}
                </details>
              </div>
            </article>;
                    })}</div>}
        {matches.length > visible && <button type="button" className="secondary" onClick={() => setVisible(value => value + 25)}>Show 25 more</button>}
      </section>
    </>}
    <section className="card">
      <h2>5. Plan one creative concept test</h2>
      <p>Planning only. Hold product, audience, ages, offer, budget, schedule, placement and measurement constant; change one variable at a time. A result is directional, not proof of causal lift.</p>
      <div className="planner-fields">
        <label>Variable to test<select value={variable} onChange={event => setVariable(event.target.value)}>
          <option value="creative">Creative concept</option><option value="hook">Opening hook</option>
          <option value="offer">Offer</option><option value="audience">Audience</option><option value="age">Age band</option>
          <option value="value-rule">Value rule (keep off unless separately justified)</option>
        </select></label>
        <label>Conditions held constant<textarea value={baseline} maxLength={500} onChange={event => setBaseline(event.target.value)}/></label>
        <label>Control and alternatives (one per line)<textarea value={concepts} maxLength={1000} onChange={event => setConcepts(event.target.value)}/></label>
      </div>
      <p className="notice">Test variable: <strong>{variable}</strong>. Changing multiple variables confounds interpretation. Meta delivery, overlap, budget allocation, learning, dates and attribution can still confound results; use an appropriate randomized experiment when available.</p>
      {variable === "value-rule" && <p className="error">Value rules stay off by default. Use only a documented business-value rationale and a separately reviewed, supported experiment; do not infer customer value from demographics or historical ROAS.</p>}
      <p className="fine">The plan is in this page only and is not submitted to Meta. Select actual campaigns, audiences, sample requirements and budget through the separate reviewed workflows.</p>
    </section>
  </main>;
}
