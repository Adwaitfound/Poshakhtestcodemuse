import { adsEnvironment } from "@/ads/environment";
import Link from "next/link";
import { requireOperator } from "../../lib/auth";
import { comparisonDependencies,comparisonFailure,loadComparisonSide,type CampaignOption,type ComparisonInput,type ComparisonSide } from "../../lib/campaign-comparison";
import { dateHref,selectDates } from "../../lib/dates";
import { metaConfig } from "../../lib/meta";
import { metricGuide } from "../../lib/metric-guide";
import { signOut } from "../actions";
import CreativePreview from "../explorer/creative-preview";
import MetricHelp from "../metric-help";
import ObjectDetails from "../object-details";
import ComparisonControls,{ type ControlData } from "./comparison-controls";
export const dynamic = "force-dynamic";
export const maxDuration = 60;
type Params = Record<string, string | string[] | undefined>;
function input(params: Params, prefix: string): ComparisonInput {
    function value(key: string) {
        const raw = params[`${prefix}${key}`];
        if (raw !== undefined && typeof raw !== "string")
            throw new Error("Repeated comparison parameters are invalid.");
        return raw;
    }
    return { account: value("Account"), campaign: value("Campaign"), range: value("Range"), since: value("Since"), until: value("Until") };
}
function controls(side: ComparisonSide | null, raw: ComparisonInput, accounts: string[], defaultRange: string, campaigns: CampaignOption[]): ControlData {
    if (!side)
        return { account: accounts.includes(raw.account ?? "") ? raw.account! : accounts[0] ?? "",
            campaign: campaigns.some(campaign => campaign.id === raw.campaign) ? raw.campaign ?? "" : "",
            range: ["today", "yesterday", "7d", "30d", "90d", "lifetime", "custom"].includes(raw.range ?? "") ? raw.range! : defaultRange,
            since: raw.since ?? "", until: raw.until ?? "", campaigns };
    return { account: side.report.accountId, campaign: side.campaign?.id ?? "", range: side.selection.range,
        since: side.selection.period?.since ?? "", until: side.selection.period?.until ?? "",
        campaigns: side.report.campaigns.map(({ id, name, status }) => ({ id, name, status })) };
}
function Side({ label, side, error }: {
    label: string;
    side: ComparisonSide | null;
    error: string | null;
}) {
    if (!side)
        return <article className="card"><h2>{label}</h2>{error ? <p className="error" role="alert">{error}</p> : <p>Select a campaign above and apply the comparison.</p>}</article>;
    const { campaign, report, period, selection, matches } = side;
    const money = (value: number, currency: string) => new Intl.NumberFormat("en-IN", { style: "currency", currency, maximumFractionDigits: 2 }).format(value);
    return <article className="card comparison-side">
    <p className="eyebrow">{label.toUpperCase()} / ACCOUNT ENDING {report.accountId.slice(-4)}</p>
    <h2>{campaign?.name ?? "Select a campaign"}</h2>
    <p className="fine">{report.accountName} · {period.since} to {period.until} · {report.timezone} · {report.currency} · All countries</p>
    <MetricHelp />
    {side.campaignError && <p className="error" role="alert">{side.campaignError}</p>}
    {(report.unmatchedAds > 0 || report.unmatchedCampaignInsights > 0 || report.unmatchedAdInsights > 0) &&
            <p className="error" role="alert">Meta data may be incomplete: {report.unmatchedAds} unmatched ads, {report.unmatchedCampaignInsights} unmatched campaign insight rows and {report.unmatchedAdInsights} unmatched ad insight rows.</p>}
    {!campaign ? <p>Choose a campaign above and apply the comparison. The suggested campaign could not be selected uniquely.</p> : <>
      <p className="fine">{campaign.status.replaceAll("_", " ")} · {campaign.objective.replaceAll("_", " ")}</p>
      <ObjectDetails account={report.accountId} campaign={campaign.id}/>
      {campaign.performance ? <dl className="explorer-metrics">
        <div><dt>{metricGuide.spend.label}</dt><dd>{money(campaign.performance.spend, report.currency)}</dd></div>
        <div><dt>{metricGuide.purchases.label}</dt><dd>{campaign.performance.purchases.toLocaleString("en-IN")}</dd></div>
        <div><dt>{metricGuide.value.label}</dt><dd>{money(campaign.performance.value, report.currency)}</dd></div>
        <div><dt>{metricGuide.roas.label}</dt><dd>{campaign.performance.spend > 0 ? `${(campaign.performance.value / campaign.performance.spend).toFixed(2)}x` : "Unavailable"}</dd></div>
      </dl> : <p className="error">Meta returned no campaign insights row for this period; metrics are unavailable.</p>}
      {matches?.status === "connected" ? <p>Shopify orders with matching IDs: <strong>{matches.orders}</strong> · Original value before refunds: <strong>{money(matches.value, matches.currency)}</strong>.</p>
                : <p className="fine">Shopify ID matches unavailable: {matches?.message ?? "No match report was loaded."}</p>}
      <p className="fine">ID matches are not verified ad-driven sales, event reconciliation or ROAS. Campaign-only matches are included. Original value includes tax and shipping and does not deduct refunds.</p>
      <p><Link prefetch={false} href={dateHref("/ads/explorer", selection, { account: report.accountId, campaign: campaign.id })}>Open campaign and save creative references →</Link></p>
      <p><Link prefetch={false} href={dateHref("/ads/audience", selection, { account: report.accountId, campaign: campaign.id })}>Inspect this campaign’s audience →</Link></p>
      <details className="review-details"><summary>Show {campaign.ads.length} ads and creatives</summary>
        {campaign.ads.length === 0 && <p>No ads returned by Meta for this campaign.</p>}
        {campaign.ads.map(ad => <div className="comparison-ad" key={ad.id}>
          <CreativePreview url={ad.creative?.thumbnail ?? null} name={ad.name}/>
          <div><h3>{ad.name}</h3><p className="fine">{ad.status.replaceAll("_", " ")}</p>
            {ad.creative && <p className="fine">Creative: {ad.creative.name || "Name not returned by Meta"}</p>}
            <ObjectDetails account={report.accountId} campaign={campaign.id} ad={ad.id} creative={ad.creative?.id}/>
            {ad.creative?.title && <p><strong>{ad.creative.title}</strong></p>}
            {ad.creative?.body && <p className="creative-copy">{ad.creative.body}</p>}
            {!ad.creative && <p className="fine">Creative details unavailable.</p>}
            <p className="fine">{ad.creative?.videoId ? "Video thumbnail only; playback unavailable." : "Media preview may be missing or expired."}</p>
            {ad.performance ? <p className="fine">Meta ad spend {money(ad.performance.spend, report.currency)} · {ad.performance.purchases} website purchases · {ad.performance.spend > 0 ? `${(ad.performance.value / ad.performance.spend).toFixed(2)}x ROAS` : "ROAS unavailable"}</p>
                    : <p className="fine">Ad-level insights unavailable for this period.</p>}
          </div>
        </div>)}
      </details>
    </>}
  </article>;
}
export default async function Compare({ searchParams }: {
    searchParams: Promise<Params>;
}) {
    await requireOperator();
    const params = await searchParams;
    let config: ReturnType<typeof metaConfig> = null;
    let setupError = "";
    try {
        config = metaConfig(adsEnvironment());
        if (!config)
            throw new Error("Meta is not configured.");
    }
    catch (issue) {
        setupError = comparisonFailure(issue);
    }
    const dependencies = comparisonDependencies();
    const now = new Date();
    const load = async (prefix: string, range: string, name: string) => {
        let raw: ComparisonInput = {};
        let campaigns: CampaignOption[] = [];
        try {
            raw = input(params, prefix);
            if (!config)
                throw new Error(setupError);
            const account = raw.account ?? config.ids[0];
            if (!account || !config.ids.includes(account))
                throw new Error("Select a configured account.");
            selectDates({ ...raw, range: raw.range ?? range }, now);
            if (raw.campaign !== undefined && raw.campaign !== "" && !/^\d+$/.test(raw.campaign))
                throw new Error("Select a valid campaign ID.");
            campaigns = await dependencies.campaigns(config, account);
            if (raw.campaign === "")
                return { raw, side: null, error: null, campaigns };
            return { raw, side: await loadComparisonSide(config, raw, range, name, now, dependencies), error: null, campaigns };
        }
        catch (issue) {
            return { raw, side: null, error: comparisonFailure(issue), campaigns };
        }
    };
    const [a, b] = await Promise.all([
        load("a", "lifetime", "Master Sales Ad"),
        load("b", "90d", "ASC+ Posh All New OCT26")
    ]);
    return <div className="explorer-shell">
    <header className="topbar"><Link href="/ads">← Dashboard</Link><span>Read-only comparison</span><form action={signOut}><button className="text-button">Sign out</button></form></header>
    <main>
      <p className="eyebrow">META + SHOPIFY / CAMPAIGN COMPARISON</p><h1>Compare campaigns side by side</h1>
      <p className="muted">Choose two campaigns and independent date ranges. Initially we look for Master Sales Ad lifetime and ASC+ Posh All New OCT26 over 90 days in the first configured account; if exact names repeat, a unique archived match is preferred. Select them manually if unavailable.</p>
      {config && <ComparisonControls key={JSON.stringify([params, !!a.side, !!b.side])} accounts={config.ids} left={controls(a.side, a.raw, config.ids, "lifetime", a.campaigns)} right={controls(b.side, b.raw, config.ids, "90d", b.campaigns)}/>}
      <div className="notice"><strong>Comparison is descriptive, not a controlled test.</strong> Different dates, campaign objectives, audiences, products, budgets and attribution can change results.
        All-country Meta website purchases use 7-day click / 1-day view and impression-date reporting; zero may reflect missing tracking. Tracking is not verified. ROAS is not profit or a prediction.
        Shopify matches are separate, not proof of attribution. Product identities and landing pages are not supplied by this view; creative copy and images are clues only.</div>
      <p className="fine explorer-context">Dates are UTC calendar selections; Meta interprets them in the account time zone and Shopify uses UTC. Lifetime ends yesterday and starts on each account’s creation date. Today is incomplete. Shopify is unavailable beyond its normal 60-day order-access window.</p>
      <div className="two-column comparison-results">
        <Side label="Campaign A" side={a.side} error={a.error}/><Side label="Campaign B" side={b.side} error={b.error}/>
      </div>
    </main>
  </div>;
}
