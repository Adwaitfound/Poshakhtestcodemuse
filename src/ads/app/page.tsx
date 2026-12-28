import Link from "next/link";
import { requireOperator } from "../lib/auth";
import { dailyPriorities } from "../lib/daily-priorities";
import { loadDashboard } from "../lib/dashboard";
import { dateHref,selectDates,type DateParams } from "../lib/dates";
import { metricGuide } from "../lib/metric-guide";
import { comparisonGate,type AccountReport,type Period } from "../lib/reporting";
import { signOut } from "./actions";
import CampaignPlanner from "./campaign-planner";
import DateSelector from "./date-selector";
import GuidedSteps from "./guided-steps";
import MetricHelp from "./metric-help";
import ObjectDetails from "./object-details";
import TrackingReview from "./tracking-review";
import UnitEconomics from "./unit-economics";
export const dynamic = "force-dynamic";
export const maxDuration = 60;
function money(value: number, currency: string) {
    return new Intl.NumberFormat("en-IN", { style: "currency", currency, maximumFractionDigits: 2 }).format(value);
}
function formatReadTime(value: string) {
    return value.replace("T", " ").replace(/\.\d{3}Z$/, " UTC");
}
function AccountCard({ account }: {
    account: AccountReport & {
        period: Period;
    };
}) {
    return <article className="card account-card">
    <div className="section-top">
      <div><p className="eyebrow">META ACCOUNT</p><h3>{account.name}</h3></div>
      <span className={`badge ${account.status === 1 ? "good" : "warning"}`}>
        {account.status === 1 ? "Active" : `Review status ${account.status}`}
      </span>
    </div>
    <dl className="account-metrics">
      <div><dt>{metricGuide.spend.label}</dt><dd>{money(account.spend, account.currency)}</dd></div>
      <div><dt>{metricGuide.purchases.label}</dt><dd>{account.purchases.toLocaleString("en-IN")}</dd></div>
      <div><dt>{metricGuide.roas.label}</dt><dd>{account.roas === null ? "Not available" : `${account.roas.toFixed(2)}x`}</dd></div>
      <div><dt>{metricGuide.cpa.label}</dt><dd>{account.cpa === null ? "Not available" : money(account.cpa, account.currency)}</dd></div>
    </dl>
    <p className="fine">{account.currency} / {account.timezone} · {account.period.since} to {account.period.until}</p>
    <p className="fine">Website purchase value: {money(account.purchaseValue, account.currency)}.
      Reported zero purchases can also mean missing tracking.</p>
    <div className="account-footer">Reporting only <span>Not an approval to spend</span></div>
    <ObjectDetails account={account.id}/>
  </article>;
}
export default async function Dashboard({ searchParams }: {
    searchParams: Promise<DateParams>;
}) {
    const operator = await requireOperator();
    const params = await searchParams;
    let dateError = "";
    let selection: ReturnType<typeof selectDates>;
    try {
        selection = selectDates(params);
    }
    catch (issue) {
        dateError = issue instanceof Error ? issue.message : "Invalid date range.";
        selection = selectDates({});
    }
    const { meta, shopify } = dateError
        ? { meta: [], shopify: { status: "error" as const, message: dateError } }
        : await loadDashboard(selection.period);
    const accounts = meta.flatMap(result => result.status === "connected" ? [result.data] : []);
    const unavailable = meta.filter(result => result.status !== "connected");
    const lastMetaRead = meta.flatMap(result => result.status === "connected" && result.fetchedAt ? [result.fetchedAt] : [])
        .sort().at(-1) ?? null;
    const lastShopifyRead = shopify.status === "connected" ? shopify.fetchedAt : null;
    const lastUpdate = [lastMetaRead, lastShopifyRead].filter((value): value is string => value !== null).sort().at(-1) ?? null;
    const issues = comparisonGate(accounts);
    const priorities = dailyPriorities(meta, shopify, selection);
    return <div className="app-shell">
    <div className="workspace">
      <header className="topbar">
        <span><span className="status-dot"/> Reports only · Changes need separate approval</span>
        <form action={signOut}><button className="text-button">Sign out</button></form>
      </header>
      <main>
        <div className="page-heading"><div><h1>Your ads, at a glance.</h1>
          <p className="muted">Check results below, or start your next test.</p></div>
          <Link className="button" href="/ads/test-scale" prefetch={false}>Test &amp; Scale</Link></div>
        <section className="last-update card" aria-labelledby="last-update-title">
          <div className="last-update-heading">
            <div><h2 id="last-update-title">Latest report update</h2>
              <p>{lastUpdate ? <>Most recent successful refresh: <time dateTime={lastUpdate}>{formatReadTime(lastUpdate)}</time></> :
            "No successful report refresh yet."}</p></div>
            <a className="button secondary" href={dateHref("/ads", selection)}>Refresh reports</a>
          </div>
          <dl>
            <div><dt>Meta</dt><dd>{lastMetaRead ? `${accounts.length} of 3 accounts · ${formatReadTime(lastMetaRead)}` :
            `${accounts.length} of 3 accounts · no successful read`}</dd></div>
            <div><dt>Shopify</dt><dd>{lastShopifyRead ? `Connected · ${formatReadTime(lastShopifyRead)}` :
            shopify.status === "error" ? "Needs attention" : "No successful read"}</dd></div>
          </dl>
          <p className="fine">Reports update when you refresh this page; there are no scheduled updates.</p>
        </section>
        <section className="daily-priorities" aria-label="Today's priorities">
          <h2>Today&apos;s priorities</h2>
          <p className="fine">Based on the selected dates, not a live alert or permission to change spending.</p>
          <div className="priority-grid">{priorities.map((priority, index) => <article className="card" key={priority.title}>
            <span className="eyebrow">Next action {index + 1}</span><h3>{priority.title}</h3>
            <p>{priority.reason}</p><p className="fine">{priority.source}</p>
            <Link href={priority.href} prefetch={false}>{priority.action}</Link>
          </article>)}</div>
        </section>
        <GuidedSteps label="Home steps" steps={[
            { title: "Check results", description: "Choose dates, then check each account. Missing data is not zero.", content: <>
        <section id="overview">
          <DateSelector key={`${selection.range}-${selection.period?.since ?? ""}-${selection.period?.until ?? ""}`} selection={selection}/>
          {dateError && <p className="error" role="alert">{dateError} No report was loaded.</p>}
          <div className="period-bar"><span>Selected dates</span><strong>{selection.period ? `${selection.period.since} to ${selection.period.until}` : "Lifetime: each account’s creation date through yesterday"}</strong></div>
          <div className="connection-strip" aria-label="Reporting status">
            <span><strong>Meta:</strong> {accounts.length} of 3 reporting</span>
            <span><strong>Shopify:</strong> {shopify.status === "connected" ? "Connected" : shopify.status === "error" ? "Needs attention" : "Unavailable"}</span>
            <a href={dateHref("/ads", selection)}>Refresh</a>
          </div>
        </section>

        <section id="accounts">
          <div className="section-heading"><div><h2>Your ad accounts</h2></div></div>
          <p className="fine">Accounts stay separate. Viewing reports never changes your ads.</p>
          <MetricHelp />
          {!selection.period && <p className="notice">Lifetime periods begin on different account creation dates. Their totals cover different lengths of time and are not directly comparable.</p>}
          <div className="account-grid">
            {accounts.map(account => <AccountCard key={account.id} account={account}/>)}
          </div>
          {unavailable.length > 0 && <div className="card connection-issue">
            <p role={unavailable.some(result => result.status === "error") ? "alert" : undefined}>
              <strong>{unavailable.length} Meta account{unavailable.length === 1 ? "" : "s"} unavailable.</strong> Check the connection before judging results.
            </p>
            <a className="button secondary" href="#connections">Check connection</a>
            <details className="advanced-details"><summary>Connection error details</summary>
              {unavailable.map((result, index) => <p key={index} className="fine">{result.message}</p>)}
            </details>
          </div>}
          <details className="card review-card"><summary>How to interpret these numbers</summary>
            <ul>{issues.map(issue => <li key={issue}>{issue}</li>)}</ul>
            <p className="fine">Meta-attributed website purchases use 7-day click / 1-day view, impression dates and each account&apos;s time zone. Zero purchases may reflect missing tracking. ROAS is not profit.</p>
            <p className="fine">No spend or revenue is summed across accounts: audiences and attributed purchases can overlap.</p>
          </details>
        </section>
        </> },
            { title: "Plan your budget", description: "Use your costs and historical evidence. Estimates are not spending approval.", content: <>
        <UnitEconomics average={shopify.status === "connected" && shopify.data.currency === "INR" && shopify.data.orders > 0
                        ? shopify.data.grossOrderValue / shopify.data.orders : null}/>
        <details className="card"><summary>Optional: draft a two-account test budget</summary><CampaignPlanner /></details>
        </> },
            { title: "Connections & tracking", description: "Resolve missing data and verify purchase tracking before judging performance.", content: <>
        <section id="connections">
          <div className="section-heading"><div><p className="eyebrow">PRIVATE CONNECTIONS</p><h2>Data sources</h2></div></div>
          <div className="two-column">
            <article className="card">
              <p className="eyebrow">META / MARKETING API</p><h3>Three accounts. Read access only.</h3>
              <p className="muted">An authorised administrator configures a server-side token with ads_read and access to your three accounts.</p>
              <ul className="check-list"><li>Three account IDs and a supported API version</li><li>Tokens never appear in the browser or URL</li><li>Reporting needs ads_read; optional paused creation requires a separate ads_management token</li></ul>
              <p className="fine">Initial connection is server-configured. Self-service OAuth connection is not implemented yet.</p>
              <p className="fine">Last successful report-read time appears above. Meta token expiry is not shown because no reliable expiry value is certified here; a successful read does not prove permanence.</p>
            </article>
            <article className="card">
              <p className="eyebrow">SHOPIFY / ADMIN API</p><h3>Your store's actual orders.</h3>
              <p className="muted">Configure authorised read_orders access for your store. No order edits, customer exports or inventory dependency.</p>
              {shopify.status === "connected" ? <>
                <span className="badge good">{shopify.data.domain}</span>
                <dl className="account-metrics">
                  <div><dt>Paid / refunded orders</dt><dd>{shopify.data.orders}</dd></div>
                  <div><dt>Order value before refunds</dt><dd>{money(shopify.data.grossOrderValue, shopify.data.currency)}</dd></div>
                </dl>
                <p className="fine">Non-cancelled paid, partially refunded and refunded orders created in the UTC period.
                  Original order value includes tax/shipping; refunds are not deducted. This is not net revenue, profit or ad-attributed sales.</p>
                <p className="fine">Store time zone: {shopify.data.timezone}. Fetched: {shopify.fetchedAt}.</p>
              </> : <p className={shopify.status === "error" ? "error" : "notice"} role={shopify.status === "error" ? "alert" : undefined}>{shopify.message}</p>}
            </article>
          </div>
        </section>

        <section id="tracking">
          <div className="section-heading"><div><p className="eyebrow">MEASUREMENT FIRST</p><h2>Tracking health</h2></div><span className="badge warning">Not yet verified</span></div>
          <TrackingReview />
          <p className="fine">These are operator self-checks, not automated tracking diagnostics. Scaling remains unavailable.</p>
        </section>

        <details id="next" className="card">
          <summary>What is planned for later?</summary>
          <div className="section-heading"><div><p className="eyebrow">AFTER DATA VALIDATION</p><h2>From insight to execution</h2></div></div>
          <div className="roadmap-grid">
            <article className="card"><span className="step">01</span><h3>Review the two-account test</h3><p className="muted">Review tracking and comparable data before approving where campaigns may run.</p></article>
            <article className="card"><span className="step">02</span><h3>Launch your content</h3><p className="muted">Shopify links, your videos/images, approved copy and a bounded test budget.</p></article>
            <article className="card"><span className="step">03</span><h3>Optimise with control</h3><p className="muted">Approve evidence-based changes before enabling bounded automation.</p></article>
          </div>
          <Link className="button secondary" href="/ads/insights" prefetch={false}>Open creative insights and product margins</Link>
          <p className="fine">Planned, not enabled. No system can guarantee ROAS or sales. Low spend alone is not a reason to pause an ad.</p>
        </details>
        </> }
        ]} finish={<Link className="button" href="/ads/test-scale" prefetch={false}>Open Test &amp; Scale</Link>}/>
        <footer>Private workspace / {operator.email} / All reporting is fetched on request; no scheduled sync yet.</footer>
      </main>
    </div>
  </div>;
}
