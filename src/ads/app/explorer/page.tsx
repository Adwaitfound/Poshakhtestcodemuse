import { adsEnvironment } from "@/ads/environment";
import Link from "next/link";
import { requireOperator } from "../../lib/auth";
import { dateHref,selectDates,type DateParams } from "../../lib/dates";
import { fetchExplorer,type ExplorerAd,type ExplorerCampaign } from "../../lib/explorer";
import { metaConfig,resolveMetaPeriod } from "../../lib/meta";
import { metricGuide } from "../../lib/metric-guide";
import { signOut } from "../actions";
import DateSelector from "../date-selector";
import MetricHelp from "../metric-help";
import ObjectDetails from "../object-details";
import CreativePreview from "./creative-preview";
import MetaPreview from "./meta-preview";
import SaveReference from "./save-reference";
export const dynamic = "force-dynamic";
export const maxDuration = 60;
function Performance({ data, currency }: {
    data: ExplorerCampaign["performance"];
    currency: string;
}) {
    if (!data)
        return <p className="fine">No insights row returned for this period; metrics unavailable.</p>;
    const money = (value: number) => new Intl.NumberFormat("en-IN", { style: "currency", currency, maximumFractionDigits: 2 }).format(value);
    return <dl className="explorer-metrics">
    <div><dt>{metricGuide.spend.label}</dt><dd>{money(data.spend)}</dd></div>
    <div><dt>{metricGuide.purchases.label}</dt><dd>{data.purchases.toLocaleString("en-IN")}</dd></div>
    <div><dt>{metricGuide.value.label}</dt><dd>{money(data.value)}</dd></div>
    <div><dt>{metricGuide.roas.label}</dt><dd>{data.spend > 0 ? `${(data.value / data.spend).toFixed(2)}x` : "Unavailable"}</dd></div>
  </dl>;
}
function AdCard({ ad, accountId, currency }: {
    ad: ExplorerAd;
    accountId: string;
    currency: string;
}) {
    const creative = ad.creative;
    return <article className="card explorer-ad">
    <div>
      <CreativePreview url={creative?.thumbnail ?? null} name={ad.name}/>
      <p className="fine">The image above is a thumbnail. Open Meta&apos;s preview to see the ad and play video where available.</p>
      {creative && <MetaPreview key={`${accountId}-${creative.id}`} account={accountId} creativeId={creative.id}/>}
    </div>
    <div>
      <p className="eyebrow">AD <span className="badge">{ad.status.replaceAll("_", " ")}</span></p>
      <h3>{ad.name}</h3>
      {creative ? <>
        <p className="fine">Creative: {creative.name || "Name not returned by Meta"}</p>
        {creative.title && <p><strong>{creative.title}</strong></p>}
        {creative.body && <p className="creative-copy">{creative.body}</p>}
      </> : <p className="fine">Creative details were not returned by Meta.</p>}
      <Performance data={ad.performance} currency={currency}/>
      <ObjectDetails account={accountId} campaign={ad.campaignId} ad={ad.id} creative={creative?.id}/>
      <SaveReference accountId={accountId} campaignId={ad.campaignId} adId={ad.id}/>
    </div>
  </article>;
}
export default async function Explorer({ searchParams }: {
    searchParams: Promise<DateParams & {
        account?: string;
        campaign?: string;
    }>;
}) {
    await requireOperator();
    const params = await searchParams;
    let selection = selectDates({});
    let period = selection.period!;
    let config: ReturnType<typeof metaConfig> = null;
    let error = "";
    let report: Awaited<ReturnType<typeof fetchExplorer>> | null = null;
    try {
        selection = selectDates(params);
        config = metaConfig(adsEnvironment());
        if (!config)
            throw new Error("Meta is not configured. Configure read-only access first.");
        const accountId = params.account === undefined ? config.ids[0] : params.account;
        if (typeof accountId !== "string" || !config.ids.includes(accountId))
            throw new Error("Select one of the configured accounts.");
        period = await resolveMetaPeriod(config, accountId, selection.period);
        report = await fetchExplorer(config, accountId, period);
    }
    catch (issue) {
        console.error("Ads explorer failed", { type: issue instanceof Error ? issue.name : "Unknown" });
        error = issue instanceof Error && !["TypeError", "SyntaxError", "TimeoutError", "AbortError"].includes(issue.name)
            ? issue.message : "Meta could not be reached or returned invalid data. Retry and check the connection.";
    }
    const selected = report?.campaigns.find(campaign => campaign.id === params.campaign);
    const unknownCampaign = params.campaign !== undefined && !selected && !!report;
    return <div className="explorer-shell">
    <header className="topbar"><Link href={dateHref("/ads", selection)}>← Dashboard</Link><span>Read-only explorer</span><form action={signOut}><button className="text-button">Sign out</button></form></header>
    <main>
      <div className="page-heading"><div><p className="eyebrow">META / READ ONLY</p><h1>Campaign &amp; creative explorer</h1>
        <p className="muted">Review campaigns and existing ad previews. Nothing here changes Meta or launches ads.</p></div></div>
      <DateSelector key={`${selection.range}-${selection.period?.since ?? ""}-${selection.period?.until ?? ""}`} selection={selection} account={report?.accountId}/>
      <MetricHelp />
      {config && <div className="explorer-tabs" aria-label="Select ad account">
        {config.ids.map(id => <Link prefetch={false} className={`button ${report?.accountId === id ? "" : "secondary"}`} key={id} href={dateHref("/ads/explorer", selection, { account: id })}>
          Account ending {id.slice(-4)}
        </Link>)}
      </div>}
      {report && <div className="notice"><strong>Reporting context:</strong> all countries, {period.since} to {period.until}; Meta account time zone, 7-day click / 1-day view, impression-date reporting.
        Website purchase value divided by spend is attributed ROAS, not profit or a forecast. A zero can also reflect missing tracking. Campaigns are ordered by spend, not recommended.</div>}
      {error && <p className="error" role="alert">{error}</p>}
      {report && <>
        <p className="fine explorer-context">{report.accountName} / {report.currency} / {report.timezone}. Active, paused, archived and other Meta-returned statuses are included. Results are limited to what Meta returns and the specified status filter.</p>
        <ObjectDetails account={report.accountId}/>
        <p><Link prefetch={false} href={dateHref("/ads/campaign-review", selection, { account: report.accountId })}>Review campaigns alongside Shopify ID matches →</Link></p>
        <p><Link prefetch={false} href={dateHref("/ads/order-matches", selection, { account: report.accountId })}>View Shopify order ID matches →</Link></p>
        {!selected && <p><Link prefetch={false} href={dateHref("/ads/audience", selection, { account: report.accountId })}>View account audience analysis →</Link></p>}
        {(report.unmatchedAds > 0 || report.unmatchedCampaignInsights > 0 || report.unmatchedAdInsights > 0) && <p className="error" role="alert">
          Some data could not be matched to returned objects: {report.unmatchedAds} ads, {report.unmatchedCampaignInsights} campaign insight rows and {report.unmatchedAdInsights} ad insight rows. Displayed results are incomplete; check Meta Ads Manager.
        </p>}
        {unknownCampaign && <p className="error" role="alert">That campaign was not returned for this account. Select one below.</p>}
        {selected ? <section>
          <Link prefetch={false} href={dateHref("/ads/explorer", selection, { account: report.accountId })}>← All campaigns</Link>
          <div className="section-heading explorer-heading"><div><p className="eyebrow">CAMPAIGN</p><h2>{selected.name}</h2></div><span className="badge">{selected.status.replaceAll("_", " ")}</span></div>
          <ObjectDetails account={report.accountId} campaign={selected.id}/>
          <p className="fine">Objective: {selected.objective.replaceAll("_", " ")} / {selected.ads.length} ads returned</p>
          <p><Link prefetch={false} href={dateHref("/ads/audience", selection, { account: report.accountId, campaign: selected.id })}>View this campaign’s audience analysis →</Link></p>
          <p><Link prefetch={false} href={`/ads/compare?${new URLSearchParams({ aAccount: report.accountId, aCampaign: selected.id, aRange: selection.range, ...(selection.range === "custom" && selection.period ? { aSince: selection.period.since, aUntil: selection.period.until } : {}) })}`}>Compare this campaign side by side →</Link></p>
          <Performance data={selected.performance} currency={report.currency}/>
          <p className="fine">Thumbnails are loaded from Meta’s image hosts and can expire or be unavailable. Some formats expose no preview or copy. No media file is imported. Adding a reference updates only the saved draft in this browser; save any edits open in another tab first, then reload that tab.</p>
          <div className="explorer-ad-list">{selected.ads.map(ad => <AdCard key={ad.id} ad={ad} accountId={report.accountId} currency={report.currency}/>)}</div>
          {selected.ads.length === 0 && <p>No ads were returned for this campaign.</p>}
        </section> : <section>
          <div className="section-heading explorer-heading"><div><p className="eyebrow">SELECT A CAMPAIGN</p><h2>{report.campaigns.length} campaigns returned</h2></div></div>
          <div className="explorer-campaign-list">{report.campaigns.map(campaign => <article className="card" key={campaign.id}>
            <div className="section-top"><div><p className="eyebrow">CAMPAIGN</p><h3>{campaign.name}</h3></div><span className="badge">{campaign.status.replaceAll("_", " ")}</span></div>
            <ObjectDetails account={report.accountId} campaign={campaign.id}/>
            <p className="fine">Objective: {campaign.objective.replaceAll("_", " ")} / {campaign.ads.length} ads returned</p>
            <Performance data={campaign.performance} currency={report.currency}/>
            <Link prefetch={false} href={dateHref("/ads/explorer", selection, { account: report.accountId, campaign: campaign.id })}>View ads and creative →</Link>
          </article>)}</div>
          {report.campaigns.length === 0 && <p>No campaigns were returned for this account.</p>}
        </section>}
      </>}
    </main>
  </div>;
}
