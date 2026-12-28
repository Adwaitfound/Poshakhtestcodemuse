import { adsEnvironment } from "@/ads/environment";
import Link from "next/link";
import { buildActionBrief,type BriefItem } from "../../lib/action-brief";
import { requireOperator } from "../../lib/auth";
import { creationAccounts } from "../../lib/campaign-create";
import { buildCampaignReview,type MatchTotal,type ReviewCampaign } from "../../lib/campaign-review";
import { dateHref,selectDates,shopifyDateLimit,shopifyPeriodAvailable,type DateParams,type DateSelection } from "../../lib/dates";
import { fetchExplorer,type ExplorerCampaign } from "../../lib/explorer";
import { metaConfig,resolveMetaPeriod } from "../../lib/meta";
import { metricGuide } from "../../lib/metric-guide";
import { fetchOrderAttribution } from "../../lib/order-attribution";
import { reportingPeriod } from "../../lib/reporting";
import { shopifyConfig } from "../../lib/shopify";
import { signOut } from "../actions";
import DateSelector from "../date-selector";
import CreativePreview from "../explorer/creative-preview";
import GuidedSteps from "../guided-steps";
import MetricHelp from "../metric-help";
import ObjectDetails from "../object-details";
import GrowthScreen from "./growth-screen";
import ProductDemandScreen from "./product-demand-screen";
import RetargetingAudiences from "./retargeting-audiences";
export const dynamic = "force-dynamic";
export const maxDuration = 60;
const money = (amount: number, currency: string) => new Intl.NumberFormat("en-IN", {
    style: "currency", currency, maximumFractionDigits: 2
}).format(amount);
function MetaMetrics({ performance, currency }: {
    performance: ExplorerCampaign["performance"];
    currency: string;
}) {
    if (!performance)
        return <p className="fine">Meta returned no insights row for this period. Performance unavailable.</p>;
    return <dl className="explorer-metrics">
    <div><dt>{metricGuide.spend.label}</dt><dd>{money(performance.spend, currency)}</dd></div>
    <div><dt>{metricGuide.purchases.label}</dt><dd>{performance.purchases.toLocaleString("en-IN")}</dd></div>
    <div><dt>{metricGuide.value.label}</dt><dd>{money(performance.value, currency)}</dd></div>
    <div><dt>{metricGuide.roas.label}</dt><dd>{performance.spend > 0 ? `${(performance.value / performance.spend).toFixed(2)}x` : "Unavailable"}</dd></div>
  </dl>;
}
function MatchMetrics({ match, currency }: {
    match: MatchTotal | null;
    currency: string | null;
}) {
    if (!match || !currency)
        return <p className="fine">Shopify ID match data unavailable.</p>;
    return <p>{match.orders > 0
            ? <>Shopify orders with matching IDs: <strong>{match.orders}</strong> · Original value before refunds: <strong>{money(match.value, currency)}</strong></>
            : <>No unambiguous Shopify ID matches found. This does not mean no sales.</>}</p>;
}
function ReviewCard({ item, accountId, metaCurrency, shopCurrency, selection }: {
    item: ReviewCampaign;
    accountId: string;
    metaCurrency: string;
    shopCurrency: string | null;
    selection: DateSelection;
}) {
    const { campaign } = item;
    const flag = item.flag === "investigate" ? "Review candidate" : item.flag === "incomplete" ? "Data unavailable" : "Limited evidence";
    return <article className="card" id={`campaign-${campaign.id}`}>
    <div className="section-top">
      <div><p className="eyebrow">CAMPAIGN</p><h3>{campaign.name}</h3></div>
      <span className={`badge ${item.flag === "investigate" ? "good" : "warning"}`}>{flag}</span>
    </div>
    <p className="fine">Status: {campaign.status.replaceAll("_", " ")} · Objective: {campaign.objective.replaceAll("_", " ")}</p>
    <ObjectDetails account={accountId} campaign={campaign.id}/>
    <MetaMetrics performance={campaign.performance} currency={metaCurrency}/>
    <MatchMetrics match={item.match} currency={shopCurrency}/>
    {item.flag === "investigate"
            ? <p className="fine">Screening rule met: at least five Meta-reported website purchases and at least one Shopify order with a matching ID. Review creative, product, audience and tracking before considering a test. This is not a performance recommendation.</p>
            : item.flag === "incomplete"
                ? <p className="fine">A source or Meta insights row is unavailable; this campaign cannot be screened.</p>
                : <p className="fine">The screening rule was not met. A missing match or fewer than five purchases does not establish that the campaign failed.</p>}
    {item.campaignOnly && item.campaignOnly.orders > 0 && <p className="fine">{item.campaignOnly.orders} Shopify ID-matched order(s) have only a campaign ID and cannot be assigned to an ad.</p>}
    <details className="review-details"><summary>Review {item.ads.length} ads and creatives ({item.ads.filter(ad => ad.flag === "investigate").length} meet the screening rule)</summary>
      <p className="fine">Ad-level Shopify matches require an ad ID; campaign-only matches are excluded from these ad rows. Meta campaign totals may not equal the displayed ad totals.</p>
      <div className="explorer-ad-list">{item.ads.map(({ ad, match, flag }) => <article className="review-ad" key={ad.id}>
        <div><CreativePreview url={ad.creative?.thumbnail ?? null} name={ad.name}/>
          <p className="fine">{ad.creative?.videoId ? "Video thumbnail only; playback unavailable." : "Preview may be missing or expired."}</p></div>
        <div>
          <p className="eyebrow">AD · {ad.status.replaceAll("_", " ")}</p><h3>{ad.name}</h3>
          {ad.creative && <p className="fine">Creative: {ad.creative.name || "Name not returned by Meta"}</p>}
          <ObjectDetails account={accountId} campaign={campaign.id} ad={ad.id} creative={ad.creative?.id}/>
          <span className={`badge ${flag === "investigate" ? "good" : "warning"}`}>{flag === "investigate" ? "Creative to review" : flag === "incomplete" ? "Data unavailable" : "Limited evidence"}</span>
          {ad.creative?.title && <p><strong>{ad.creative.title}</strong></p>}
          {ad.creative?.body && <p className="creative-copy">{ad.creative.body}</p>}
          {!ad.creative && <p className="fine">Creative details unavailable.</p>}
          <MetaMetrics performance={ad.performance} currency={metaCurrency}/>
          <MatchMetrics match={match} currency={shopCurrency}/>
          <p className="fine">{ad.performance && ad.performance.purchases < 20 ? "Fewer than 20 Meta purchases: limited evidence." : "Review tracking and context; reported performance does not establish causation."}</p>
        </div>
      </article>)}</div>
      {item.ads.length === 0 && <p>No ads returned by Meta for this campaign.</p>}
    </details>
    <p className="review-link"><Link prefetch={false} href={dateHref("/ads/explorer", selection, { account: accountId, campaign: campaign.id })}>Open campaign and save creative references →</Link></p>
    {campaign.status === "ACTIVE" && creationAccounts.some(id => id === accountId) &&
            <p className="review-link"><Link prefetch={false} href={`/ads/campaign-pause?${new URLSearchParams({ account: accountId, campaign: campaign.id })}`}>Review a possible pause →</Link></p>}
    {["ACTIVE", "PAUSED"].includes(campaign.status) && creationAccounts.some(id => id === accountId) &&
            <p className="review-link"><Link prefetch={false} href={`/ads/campaign-budget?${new URLSearchParams({ account: accountId, campaign: campaign.id })}`}>Review campaign daily budget →</Link></p>}
  </article>;
}
function ActionBrief({ items, currency }: {
    items: BriefItem[];
    currency: string;
}) {
    return <section className="card audience-section">
    <p className="eyebrow">ACTION BRIEF / REVIEW ONLY</p><h2>Where to investigate next</h2>
    <p>These are screening prompts, not instructions to change or restart a campaign. The 3× goal is your target, not a verified break-even point. Tracking, product margins, campaign purpose and current settings must be checked first.</p>
    {items.length === 0 ? <p>No campaign in this account and period met these screens. This does not mean all campaigns are performing well; missing data is not zero.</p>
            : <ul>{items.map(({ kind, item }) => {
                    const p = item.campaign.performance;
                    if (!p)
                        return null;
                    return <li key={kind}>
          <strong>{kind === "active-sales" ? "Review active sales spend" : kind === "traffic" ? "Check the traffic campaign’s purpose" : "Inspect a paused campaign’s creatives"}</strong>
          {": "}<a href={`#campaign-${item.campaign.id}`}>{item.campaign.name}</a> ({item.campaign.status.replaceAll("_", " ")}):
          {" "}{money(p.spend, currency)} spend, {p.purchases.toLocaleString("en-IN")} Meta website purchases, {(p.value / p.spend).toFixed(2)}× Meta ROAS.
          {" "}{kind === "active-sales"
                            ? "Highest-spend active sales campaign below 3× in this period. Check tracking, product mix, creatives and recent trend before proposing a budget or targeting change."
                            : kind === "traffic"
                                ? "Highest-spend active traffic campaign in this period. Check whether its goal is store visits or online sales; purchase ROAS alone does not measure store visits."
                                : "Highest-spend paused sales campaign meeting the existing five-purchase and Shopify-ID screen. Review its ads and products for a possible future test; do not restart it unchanged."}
          {p.purchases < 20 && " Fewer than 20 reported purchases: evidence is limited."}
        </li>;
                })}</ul>}
    <p className="fine">The screens choose the highest-spend match per category for the selected account and dates; they are not statistically validated rankings. Shopify IDs do not prove attribution. No update, approval or automated monitoring is implemented here.</p>
  </section>;
}
export default async function CampaignReview({ searchParams }: {
    searchParams: Promise<DateParams & {
        account?: string;
    }>;
}) {
    await requireOperator();
    const params = await searchParams;
    let selection = selectDates({});
    let period = reportingPeriod();
    let config: ReturnType<typeof metaConfig> = null;
    let account = "";
    let report: Awaited<ReturnType<typeof fetchExplorer>> | null = null;
    let shopify: Awaited<ReturnType<typeof fetchOrderAttribution>> | null = null;
    let metaError = "";
    let shopError = "";
    try {
        selection = selectDates(params);
        config = metaConfig(adsEnvironment());
        if (!config)
            throw new Error("Meta is not configured.");
        account = params.account === undefined ? config.ids[0] ?? "" : params.account;
        if (typeof account !== "string" || !config.ids.includes(account))
            throw new Error("Select a configured account.");
        period = await resolveMetaPeriod(config, account, selection.period);
        const meta = config;
        const results = await Promise.allSettled([
            fetchExplorer(meta, account, period),
            (async () => {
                if (!selection.period || !shopifyPeriodAvailable(period))
                    throw new Error(shopifyDateLimit);
                const shop = shopifyConfig(adsEnvironment());
                if (!shop)
                    throw new Error("Shopify is not configured.");
                return fetchOrderAttribution(meta, shop, period);
            })()
        ]);
        function failure(issue: unknown, provider: string) {
            console.error("Campaign review failed", { provider, type: issue instanceof Error ? issue.name : "Unknown" });
            return issue instanceof Error && !["TypeError", "SyntaxError", "TimeoutError", "AbortError"].includes(issue.name)
                ? issue.message : `${provider} could not be reached or returned invalid data. Retry and check the connection.`;
        }
        if (results[0].status === "fulfilled")
            report = results[0].value;
        else
            metaError = failure(results[0].reason, "Meta");
        if (results[1].status === "fulfilled")
            shopify = results[1].value;
        else
            shopError = failure(results[1].reason, "Shopify ID matching");
    }
    catch (issue) {
        console.error("Campaign review setup failed", { type: issue instanceof Error ? issue.name : "Unknown" });
        metaError = issue instanceof Error ? issue.message : "Campaign review setup failed.";
    }
    const review = report ? buildCampaignReview(report, shopify?.summary.groups ?? null) : null;
    const active = review?.campaigns.filter(item => (item.campaign.performance?.spend ?? 0) > 0 || (item.match?.orders ?? 0) > 0) ?? [];
    const rest = review?.campaigns.filter(item => !((item.campaign.performance?.spend ?? 0) > 0 || (item.match?.orders ?? 0) > 0)) ?? [];
    const candidates = active.filter(item => item.flag === "investigate").length;
    return <div className="explorer-shell">
    <header className="topbar"><Link href={dateHref("/ads", selection)}>← Dashboard</Link><span>Read-only campaign review</span><form action={signOut}><button className="text-button">Sign out</button></form></header>
    <main>
      <p className="eyebrow">REVIEW ADS</p><h1>Understand what is happening.</h1>
      <p className="muted">Choose dates and an account, then follow the steps below. Reviewing never changes your ads.</p>
      <DateSelector key={`${selection.range}-${selection.period?.since ?? ""}-${selection.period?.until ?? ""}`} selection={selection} account={account || undefined}/>
      <MetricHelp />
      {config && <div className="explorer-tabs" aria-label="Select ad account">
        {config.ids.map(id => <Link key={id} prefetch={false} href={dateHref("/ads/campaign-review", selection, { account: id })} className={`button ${account === id ? "" : "secondary"}`}>Account ending {id.slice(-4)}</Link>)}
      </div>}
      <div className="notice"><strong>These are different measurements.</strong> Meta reports attributed website purchases; Shopify counts orders containing matching IDs, not verified ad-driven sales.
        Never add the counts, calculate ROAS from Shopify matches, or treat a match as proof of causation. Tracking remains unverified. This report does not change ads or budgets; a separate campaign-pause review may be available.</div>
      {metaError && <p className="error" role="alert">Meta campaign review unavailable: {metaError}</p>}
      {shopError && <p className="error" role="alert">Shopify ID matches unavailable: {shopError} Meta data can still be reviewed where available.</p>}
      <GuidedSteps label="Campaign review steps" steps={[
            { title: "Review campaigns", description: "Open a campaign to inspect its ads. A candidate is something to investigate, not a proven winner.", content: <>
      {!report && <p className="notice">Campaign results are unavailable. Check the connection error above before drawing conclusions.</p>}
      {report && review && <>
        <details className="advanced-details"><summary>Reporting context &amp; limitations</summary>
        <p className="fine explorer-context">{report.accountName} / {report.accountId} · Meta {report.currency} / {report.timezone} · Shopify {shopify?.currency ?? "unavailable"}.
          Meta: all-country delivery, {period.since} to {period.until} in the account time zone, 7-day click / 1-day view and impression-date reporting.
          Shopify: all-country orders created on those dates in UTC; non-cancelled paid, partially refunded or refunded orders, original value before refunds including tax and shipping. Time windows, geography, scope and attribution differ.</p>
        <p className="fine">Meta zeros can reflect missing tracking or omitted actions. Shopify matches depend on available exact IDs; unmatched, conflicting or missing IDs are not sales of zero. Meta data may include non-sales campaigns and retargeting. ROAS is not profit; small samples are unreliable.</p>
        {shopify && <p className="fine">{shopify.summary.unmatchedOrders} store orders had no match and {shopify.summary.ambiguousOrders} had conflicting IDs across the three accounts. They are not included in campaign counts.</p>}</details>
        {(report.unmatchedAds > 0 || report.unmatchedCampaignInsights > 0 || report.unmatchedAdInsights > 0 || review.unmatchedGroups > 0) &&
                            <p className="error" role="alert">Some results could not be matched: {report.unmatchedAds} ads, {report.unmatchedCampaignInsights} campaign insight rows, {report.unmatchedAdInsights} ad insight rows and {review.unmatchedGroups} Shopify ID groups. Review is incomplete.</p>}
        <div className="section-heading explorer-heading"><div><p className="eyebrow">SCREENING, NOT RANKING</p><h2>{candidates} review candidates · {active.length} campaigns with activity</h2></div></div>
        <p className="muted">A candidate has at least five Meta purchases and one Shopify ID match. This arbitrary screen does not prove strong performance or statistical significance; ROAS, product mix, sample size and tracking still need review.</p>
        <div className="explorer-campaign-list">{active.map(item => <ReviewCard key={item.campaign.id} item={item} accountId={account} metaCurrency={report.currency} shopCurrency={shopify?.currency ?? null} selection={selection}/>)}</div>
        {active.length === 0 && <p>No campaigns with reported spend or matching IDs were returned.</p>}
        {rest.length > 0 && <details className="card audience-section"><summary>Show {rest.length} other campaigns without reported spend or ID matches</summary>
          <p className="fine">Missing insight rows are unavailable, not necessarily zero. These campaigns remain visible for review.</p>
          <div className="explorer-campaign-list">{rest.map(item => <ReviewCard key={item.campaign.id} item={item} accountId={account} metaCurrency={report.currency} shopCurrency={shopify?.currency ?? null} selection={selection}/>)}</div>
        </details>}
      </>}
      </> },
            { title: "Find product ideas", description: "Check recent store demand. Store-wide demand is not proof of ad performance.", content: <ProductDemandScreen key={`${selection.range}-${period.since}-${period.until}`} selection={selection}/>
            },
            { title: "Choose a next step", description: "Use the evidence to plan a test. Budget changes and pauses need a separate exact-settings review.", content: <>
        <div className="card"><h3>Plan from your evidence</h3><p>Compare recent performance, check your break-even goals and prepare an audience test.</p>
          <Link className="button" href="/ads/test-scale" prefetch={false}>Open Test &amp; Scale</Link>
        </div>
        {report && review && <ActionBrief items={buildActionBrief(review.campaigns, 3)} currency={report.currency}/>}
        <details className="card"><summary>Optional: single-period opportunity screening</summary>
          <GrowthScreen key={`${account}-${selection.range}-${period.since}-${period.until}`} account={account} selection={selection} budgetReviewAvailable={creationAccounts.some(id => id === account)}/>
        </details>
        {creationAccounts.some(id => id === account) && <details className="card"><summary>Optional: check retargeting audience availability</summary><RetargetingAudiences key={account} account={account}/></details>}
        <p><Link href="/ads/create#campaign-proposal" prefetch={false}>Review a complete campaign proposal</Link></p>
      </> }
        ]} finish={<Link className="button" href="/ads/test-scale" prefetch={false}>Continue to Test &amp; Scale</Link>}/>
    </main>
  </div>;
}
