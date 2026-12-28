import { adsEnvironment } from "@/ads/environment";
import Link from "next/link";
import { fetchAudience,type AudienceSection } from "../../lib/audience";
import { analyseAudience,comparisonMinimumPurchases } from "../../lib/audience-analysis";
import { requireOperator } from "../../lib/auth";
import { dateHref,selectDates,shopifyDateLimit,shopifyPeriodAvailable,type DateParams } from "../../lib/dates";
import { metaConfig,resolveMetaPeriod } from "../../lib/meta";
import { metricGuide } from "../../lib/metric-guide";
import { reportingPeriod,type Connection,type Period } from "../../lib/reporting";
import { fetchShopifyRegions,shopifyConfig,type ShopifyRegionalReport } from "../../lib/shopify";
import { signOut } from "../actions";
import DateSelector from "../date-selector";
import GuidedSteps from "../guided-steps";
import MetricHelp from "../metric-help";
import ObjectDetails from "../object-details";
import RegionalComparison from "./region-comparison";
export const dynamic = "force-dynamic";
export const maxDuration = 60;
async function loadRegionalOrders(period: Period): Promise<Connection<ShopifyRegionalReport>> {
    try {
        const config = shopifyConfig(adsEnvironment());
        if (!config)
            return { status: "unconfigured", message: "Configure Shopify read_orders access." };
        return { status: "connected", data: await fetchShopifyRegions(config, period), fetchedAt: new Date().toISOString() };
    }
    catch (issue) {
        console.error("Shopify regional reporting failed", { type: issue instanceof Error ? issue.name : "Unknown" });
        const message = issue instanceof Error && !["TypeError", "SyntaxError", "TimeoutError", "AbortError"].includes(issue.name)
            ? issue.message : "Shopify could not be reached or returned invalid data. Retry and check the connection.";
        return { status: "error", message };
    }
}
function Interpretation({ title, section, currency, country }: {
    title: string;
    section: AudienceSection;
    currency: string;
    country?: string;
}) {
    const analysis = analyseAudience(section, country);
    const money = (value: number) => new Intl.NumberFormat("en-IN", { style: "currency", currency, maximumFractionDigits: 2 }).format(value);
    const number = (value: number) => value.toLocaleString("en-IN", { maximumFractionDigits: 2 });
    const label = (dimensions: string[]) => dimensions.join(" / ");
    const roas = (value: number | null, spend: number) => spend > 0 && value !== null ? `${(value / spend).toFixed(2)}x` : "unavailable";
    const flag = (purchases: number) => purchases < 20 ? "Limited evidence: fewer than 20 purchases." : "20+ purchases is not proof of a reliable result.";
    return <article className="card analysis-card">
    <p className="eyebrow">INTERPRETATION</p><h3>{title}</h3>
    {analysis.status === "unavailable"
            ? <p className="muted">{analysis.reason === "error" ? "Analysis unavailable because this breakdown failed. See the error below." : "No matching breakdown rows were returned; there is no evidence to interpret."}</p>
            : <>
        <p className="fine">Comparison baseline for {country ? "returned India regions" : "returned rows in this breakdown"}:
          {" "}{money(analysis.spend)} spend, {analysis.purchases === null ? "purchases unavailable" : `${number(analysis.purchases)} website purchases`}, {roas(analysis.value, analysis.spend)} ROAS.
          This is calculated from these rows, not necessarily the overall account total.</p>
        {analysis.purchases === null && <p>Meta did not provide usable website purchase metrics for this breakdown. We cannot identify converting audiences or calculate ROAS; missing data is not zero.</p>}
        {analysis.purchases === null && analysis.spendLeader && <div className="analysis-finding">
          <strong>Where spend was concentrated: {label(analysis.spendLeader.dimensions)}</strong>
          <p>Meta reported {money(analysis.spendLeader.spend)} spend ({(100 * analysis.spendLeader.spend / analysis.spend).toFixed(1)}% of breakdown spend).
            This shows delivery concentration, not sales or audience performance.</p>
        </div>}
        {analysis.purchaseLeader ? <div className="analysis-finding">
          <strong>Where purchases were concentrated: {label(analysis.purchaseLeader.dimensions)}</strong>
          <p>Meta attributed {number(analysis.purchaseLeader.purchases ?? 0)} purchases on {money(analysis.purchaseLeader.spend)} spend
            {" "}({roas(analysis.purchaseLeader.value, analysis.purchaseLeader.spend)} ROAS). This group had the most reported purchases in this breakdown; that does not make it the most efficient.
            {" "}{flag(analysis.purchaseLeader.purchases ?? 0)}</p>
        </div> : analysis.purchases !== null && <p>No website purchases were reported in these rows; check tracking before drawing conclusions.</p>}
        {analysis.relativeLeader ? <div className="analysis-finding">
          <strong>Candidate to investigate: {label(analysis.relativeLeader.dimensions)}</strong>
          <p>Its {roas(analysis.relativeLeader.value, analysis.relativeLeader.spend)} ROAS exceeded this breakdown’s {analysis.baselineRoas?.toFixed(2)}x baseline,
            {" "}with {number(analysis.relativeLeader.purchases ?? 0)} purchases on {money(analysis.relativeLeader.spend)} spend.
            {" "}{flag(analysis.relativeLeader.purchases ?? 0)} Compare the products, campaigns and retargeting behind it before considering a controlled test.</p>
        </div> : analysis.purchases !== null && analysis.value !== null && <p>No group met the rule for an above-baseline candidate: at least {comparisonMinimumPurchases} reported purchases and ROAS above this breakdown’s baseline. The threshold is a screening rule, not statistical proof.</p>}
        {analysis.noPurchaseLeader && <div className="analysis-finding">
          <strong>Spend to investigate: {label(analysis.noPurchaseLeader.dimensions)}</strong>
          <p>This group had the most spend among groups with zero reported purchases: {money(analysis.noPurchaseLeader.spend)}
            {analysis.spend > 0 ? ` (${(100 * analysis.noPurchaseLeader.spend / analysis.spend).toFixed(1)}% of breakdown spend)` : ""}.
            Review tracking, attribution delays and the ads involved before excluding it or changing spend.</p>
        </div>}
      </>}
  </article>;
}
function Breakdown({ title, labels, section, currency }: {
    title: string;
    labels: string[];
    section: AudienceSection;
    currency: string;
}) {
    const money = (value: number) => new Intl.NumberFormat("en-IN", { style: "currency", currency, maximumFractionDigits: 2 }).format(value);
    return <section className="card audience-section">
    <h2>{title}</h2>
    {section.status === "error" ? <p className="error" role="alert">{title} unavailable: {section.message}</p>
            : section.rows.length === 0 ? <p className="muted">Meta returned no breakdown rows for this period. Results are unavailable, not necessarily zero.</p>
                : <details><summary>Show detailed {title.toLowerCase()} data ({section.rows.length} rows)</summary><div className="audience-table-scroll"><table className="audience-table">
        <caption>Rows ordered by spend, not a recommendation.</caption>
        <thead><tr>{labels.map(label => <th scope="col" key={label}>{label}</th>)}
          <th scope="col">Impressions</th><th scope="col">{metricGuide.spend.label}</th><th scope="col">{metricGuide.purchases.label}</th>
          <th scope="col">{metricGuide.value.label}</th><th scope="col">{metricGuide.roas.label}</th><th scope="col">Evidence flag</th></tr></thead>
        <tbody>{section.rows.map(row => <tr key={JSON.stringify(row.dimensions)}>
          {row.dimensions.map((value, index) => <td key={`${index}-${value}`}>{value}</td>)}
          <td>{row.impressions.toLocaleString("en-IN")}</td><td>{money(row.spend)}</td>
          <td>{row.purchases === null ? "Unavailable" : row.purchases.toLocaleString("en-IN")}</td><td>{row.value === null ? "Unavailable" : money(row.value)}</td>
          <td>{row.spend > 0 && row.value !== null ? `${(row.value / row.spend).toFixed(2)}x` : "Unavailable"}</td>
          <td>{row.purchases === null ? "Purchase data unavailable" : row.purchases < 20 ? "Limited: fewer than 20 purchases" : "Review context"}</td>
        </tr>)}</tbody>
      </table></div></details>}
  </section>;
}
export default async function Audience({ searchParams }: {
    searchParams: Promise<DateParams & {
        account?: string;
        campaign?: string;
    }>;
}) {
    await requireOperator();
    const params = await searchParams;
    let selection = selectDates({});
    let period = reportingPeriod();
    let config: ReturnType<typeof metaConfig> = null;
    let report: Awaited<ReturnType<typeof fetchAudience>> | null = null;
    let shopify: Connection<ShopifyRegionalReport> | null = null;
    let error = "";
    try {
        selection = selectDates(params);
        config = metaConfig(adsEnvironment());
        if (!config)
            throw new Error("Meta is not configured. Configure read-only access first.");
        const accountId = params.account === undefined ? config.ids[0] : params.account;
        if (typeof accountId !== "string" || !config.ids.includes(accountId))
            throw new Error("Select one of the configured accounts.");
        if (params.campaign !== undefined && typeof params.campaign !== "string")
            throw new Error("Invalid campaign ID.");
        period = await resolveMetaPeriod(config, accountId, selection.period);
        [report, shopify] = await Promise.all([
            fetchAudience(config, accountId, params.campaign ?? null, period),
            selection.period && shopifyPeriodAvailable(period) ? loadRegionalOrders(period) : Promise.resolve({ status: "unconfigured", message: shopifyDateLimit } as const)
        ]);
    }
    catch (issue) {
        console.error("Ads audience page failed", { type: issue instanceof Error ? issue.name : "Unknown" });
        error = issue instanceof Error && !["TypeError", "SyntaxError", "TimeoutError", "AbortError"].includes(issue.name)
            ? issue.message : "Meta could not be reached or returned invalid data. Retry and check the connection.";
    }
    return <div className="explorer-shell">
    <header className="topbar"><Link href={dateHref("/ads", selection)}>← Dashboard</Link><span>Read-only audience analysis</span><form action={signOut}><button className="text-button">Sign out</button></form></header>
    <main>
      <div className="page-heading"><div><p className="eyebrow">META / HISTORICAL BREAKDOWNS</p><h1>Audience analysis</h1>
        <p className="muted">See where existing ads were delivered and where Meta attributed website purchases. No audiences or campaigns are changed.</p></div></div>
      <DateSelector key={`${selection.range}-${selection.period?.since ?? ""}-${selection.period?.until ?? ""}`} selection={selection} account={report?.accountId}/>
      <MetricHelp />
      {config && <div className="explorer-tabs" aria-label="Select ad account">
        {config.ids.map(id => <Link prefetch={false} key={id} className={`button ${report?.accountId === id ? "" : "secondary"}`} href={dateHref("/ads/audience", selection, { account: id })}>
          Account ending {id.slice(-4)}
        </Link>)}
      </div>}
      <div className="notice"><strong>Interpret carefully:</strong> These are historical delivery groups, not controlled audience tests or proof that a group will perform better.
        Delivery, creative, product, retargeting and spend can differ. Fewer than 20 purchases is a limited-evidence review flag, not a statistical guarantee.
        Purchase tracking is not yet verified; zeros can also mean missing tracking. No ROAS or sales are guaranteed.</div>
      {error && <p className="error" role="alert">{error}</p>}
      {report && <>
        <p className="fine explorer-context">{report.accountName} / {report.currency} / {report.timezone}<br />
          {period.since} to {period.until}, all countries, dates interpreted in the Meta account time zone; 7-day click / 1-day view and impression-date reporting.</p>
        <div className="card">
          <p className="eyebrow">REPORT SCOPE</p>
          <h2>{report.campaign ? `Campaign: ${report.campaign.name}` : "Entire account"}</h2>
          <ObjectDetails account={report.accountId} campaign={report.campaign?.id}/>
          <p className="fine">{report.campaign ? "Account tabs switch back to account-level results." : "Account-level results combine the account’s campaigns, which may have different products and audiences."}</p>
          {report.campaign
                ? <><Link prefetch={false} href={dateHref("/ads/audience", selection, { account: report.accountId })}>View entire account</Link>{" · "}<Link prefetch={false} href={dateHref("/ads/explorer", selection, { account: report.accountId, campaign: report.campaign.id })}>Back to campaign</Link></>
                : <Link prefetch={false} href={dateHref("/ads/explorer", selection, { account: report.accountId })}>Choose a campaign in the explorer →</Link>}
        </div>
        <p className="fine explorer-context">Purchase value is Meta-attributed website purchase value; ROAS is value divided by spend, not profit. Impressions are ad deliveries, not unique people. Gender and location labels come from Meta; unknown categories may appear. Groups and breakdown types overlap: do not add them together or compare across accounts as unique orders. Meta may omit or model some data, so breakdowns may not reconcile with totals.</p>
        <GuidedSteps label="Audience insight steps" steps={[
                { title: "Review patterns", description: "These describe past delivery, not a proven audience to target. Start with the observations.", content: <>
        <div className="section-heading explorer-heading"><div><p className="eyebrow">WHAT THE DATA SUGGESTS</p><h2>Patterns to investigate</h2></div></div>
        <p className="muted">Start with the observations below, then expand the source data. Candidates are hypotheses for review, not instructions to target or exclude an audience.</p>
        <div className="audience-analysis-grid">
          <Interpretation title="Age and gender · all countries" section={report.ageGender} currency={report.currency}/>
          <Interpretation title="India regions" section={report.region} currency={report.currency} country="IN"/>
          <Interpretation title="Countries" section={report.country} currency={report.currency}/>
        </div>
        <p className="fine explorer-context">The age and gender breakdown includes all countries; it is not an India-only audience. Meta did not provide a combined country/age/gender breakdown through the current connection. Regions are analysed for India only, while the detailed table includes all returned countries. Regional purchase metrics are not available in this app because Meta did not return them in our checks. When no purchase action is returned in a breakdown, purchases and ROAS are unavailable, not zero. The above-baseline candidate rule is ≥5 purchases; fewer than 20 is flagged as limited evidence. Neither threshold establishes statistical significance. Breakdown comparisons are descriptive and may not reconcile with account totals.</p>
        <div className="notice"><strong>Suggested next step:</strong> Check the campaign-level view for comparable products and prospecting versus retargeting, and verify purchase tracking. If you later approve a test, compare audiences with similar creative, budgets and timing; do not make changes based on these summaries alone.</div>
        </> },
                { title: "Check source data", description: "Expand the breakdowns to inspect the evidence behind each observation. Missing purchases are unavailable, not zero.", content: <>
        <Breakdown title="Age and gender" labels={["Age", "Gender"]} section={report.ageGender} currency={report.currency}/>
        <Breakdown title="Countries" labels={["Country"]} section={report.country} currency={report.currency}/>
        <Breakdown title="Regions by country" labels={["Country", "Region"]} section={report.region} currency={report.currency}/>
        </> },
                { title: "Check store regions", description: "Compare store and Meta geography carefully. They are different sources and should not be added together.", content: <>
          {shopify ? <RegionalComparison meta={report} shopify={shopify} period={period}/> : <p className="notice">No Shopify region report loaded. Check connections before comparing store regions.</p>}
        </> }
            ]} finish={<Link className="button" href="/ads/test-scale" prefetch={false}>Plan an audience test</Link>}/>
      </>}
    </main>
  </div>;
}
