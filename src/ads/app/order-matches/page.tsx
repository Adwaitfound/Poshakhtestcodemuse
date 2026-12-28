import { adsEnvironment } from "@/ads/environment";
import Link from "next/link";
import { requireOperator } from "../../lib/auth";
import { dateHref,selectDates,shopifyDateLimit,shopifyPeriodAvailable,type DateParams } from "../../lib/dates";
import { metaConfig } from "../../lib/meta";
import { fetchOrderAttribution } from "../../lib/order-attribution";
import { reportingPeriod } from "../../lib/reporting";
import { shopifyConfig } from "../../lib/shopify";
import { signOut } from "../actions";
import DateSelector from "../date-selector";
import GuidedSteps from "../guided-steps";
import ObjectDetails from "../object-details";
export const dynamic = "force-dynamic";
export const maxDuration = 60;
export default async function OrderMatches({ searchParams }: {
    searchParams: Promise<DateParams & {
        account?: string;
    }>;
}) {
    await requireOperator();
    const params = await searchParams;
    let selection = selectDates({});
    let period = reportingPeriod();
    let config: ReturnType<typeof metaConfig> = null;
    let result: Awaited<ReturnType<typeof fetchOrderAttribution>> | null = null;
    let account = "";
    let error = "";
    try {
        selection = selectDates(params);
        if (!selection.period || !shopifyPeriodAvailable(selection.period))
            throw new Error(shopifyDateLimit);
        period = selection.period;
        config = metaConfig(adsEnvironment());
        if (!config)
            throw new Error("Meta is not configured.");
        const shop = shopifyConfig(adsEnvironment());
        if (!shop)
            throw new Error("Shopify is not configured.");
        account = params.account === undefined ? config.ids[0] ?? "" : params.account;
        if (typeof account !== "string" || !config.ids.includes(account))
            throw new Error("Select a configured account.");
        result = await fetchOrderAttribution(config, shop, period);
    }
    catch (issue) {
        console.error("Shopify order ID matching failed", { type: issue instanceof Error ? issue.name : "Unknown" });
        error = issue instanceof Error && !["TypeError", "SyntaxError", "TimeoutError", "AbortError"].includes(issue.name)
            ? issue.message : "The providers could not be reached or returned invalid data. Retry and check the connections.";
    }
    const groups = result?.summary.groups.filter(group => group.campaign.accountId === account).sort((a, b) => b.orders - a.orders) ?? [];
    const money = (value: number, currency: string) => new Intl.NumberFormat("en-IN", { style: "currency", currency, maximumFractionDigits: 2 }).format(value);
    return <div className="explorer-shell">
    <header className="topbar"><Link href={dateHref("/ads", selection)}>← Dashboard</Link><span>Read-only ID matching</span><form action={signOut}><button className="text-button">Sign out</button></form></header>
    <main>
      <p className="eyebrow">SHOPIFY + META / ORDER ID EVIDENCE</p><h1>Orders with matching campaign IDs</h1>
      <p className="muted">Find Shopify orders carrying campaign or ad IDs that exactly match your connected Meta accounts.</p>
      <DateSelector key={`${selection.range}-${selection.period?.since ?? ""}-${selection.period?.until ?? ""}`} selection={selection} account={account || undefined}/>
      {config && <div className="explorer-tabs" aria-label="Select ad account">
        {config.ids.map(id => <Link key={id} prefetch={false} href={dateHref("/ads/order-matches", selection, { account: id })} className={`button ${account === id ? "" : "secondary"}`}>Account ending {id.slice(-4)}</Link>)}
      </div>}
      <div className="notice"><strong>Matches are not proof of attribution.</strong> Shopify stores tracking parameters from visits or order attributes; they can be stale, incomplete or manipulated.
        These are not Meta-attributed purchases, verified event matches, incremental sales or ROAS. Do not compare their totals directly to Meta conversion counts or sum them as proof of performance.</div>
      {error && <p className="error" role="alert">{error}</p>}
      {result && <>
        <GuidedSteps label="Order matching steps" steps={[
                { title: "Check match totals", description: "These are identifier matches, not proof that ads caused orders. Store and Meta counts must stay separate.", content: <>
        <p className="fine explorer-context">Shopify orders created {period.since} to {period.until} UTC, from all countries and channels. The same period’s Meta reports use impression dates and account time zones; dates and attribution differ.
          Included: non-cancelled paid, partially refunded and refunded orders. Original order value includes tax and shipping, before refunds, and is not net revenue or profit.</p>
        <div className="summary-grid">
          <article className="card metric"><p>Eligible Shopify orders</p><strong>{result.summary.totalOrders}</strong><span>Across the entire store</span></article>
          <article className="card metric"><p>Unambiguous ID matches</p><strong>{result.summary.matchedOrders}</strong><span>Across all three connected accounts</span></article>
          <article className="card metric"><p>Not assigned</p><strong>{result.summary.unmatchedOrders + result.summary.ambiguousOrders}</strong><span>{result.summary.unmatchedOrders} unmatched; {result.summary.ambiguousOrders} conflicting</span></article>
        </div>
        <div className="notice">For account ending {account.slice(-4)}: <strong>{groups.reduce((sum, group) => sum + group.orders, 0)} orders</strong> carried matching identifiers;
          their original Shopify order value was <strong>{money(groups.reduce((sum, group) => sum + group.value, 0), result.currency)}</strong>. This is not ad revenue or campaign-attributed sales.</div>
        </> },
                { title: "Inspect campaigns", description: "Find the campaign and ad names behind the matching order groups. Customer details are not shown.", content: <section className="card audience-section"><h2>Matched order groups</h2>
          <p className="fine">Matches use exact numeric IDs in Shopify order attributes or first/last visit UTM campaign and content fields. We check all three accounts; conflicting IDs or different first/last IDs are excluded.
            Ad matches must agree with the campaign when both are present. Campaign-only matches have no confirmed ad. Missing, unmatched or excluded orders are not zero conversions.
            {" "}{result.summary.unmatchedNumericOrders} unmatched orders had numeric IDs that were not found in the returned Meta objects. Deleted or inaccessible objects, other channels and absent IDs can prevent matches.</p>
          {groups.length ? <div className="audience-table-scroll"><table className="audience-table">
            <caption>Each order is counted once, under one unambiguous ID group. Order numbers, customer information and tracking URLs are not displayed.</caption>
            <thead><tr><th scope="col">Campaign</th><th scope="col">Ad</th><th scope="col">Shopify orders with matching IDs</th><th scope="col">Original order value before refunds</th></tr></thead>
            <tbody>{groups.map(group => <tr key={`${group.campaign.id}-${group.ad?.id ?? "campaign"}`}>
              <td><Link prefetch={false} href={dateHref("/ads/explorer", selection, { account, campaign: group.campaign.id })}>{group.campaign.name}</Link><ObjectDetails account={account} campaign={group.campaign.id}/></td>
              <td>{group.ad ? <>{group.ad.name}<ObjectDetails ad={group.ad.id}/></> : "Campaign only"}</td>
              <td>{group.orders}</td><td>{money(group.value, result.currency)}</td>
            </tr>)}</tbody>
          </table></div> : <p>No unambiguous matching IDs were found for this account in the returned data.</p>}
        </section>
                },
                { title: "Check shipping regions", description: "These are store shipping destinations, not Meta audience locations or regional ROAS.", content: <section className="card audience-section"><h2>Where matching orders were shipped</h2>
          <p>These are shipping destinations for ID-matched Shopify orders, not Meta’s audience location. They do not prove that the matched ad caused the order or establish regional ROAS.</p>
          {result.summary.regions.some(region => region.accountId === account) ? <div className="audience-table-scroll"><table className="audience-table">
            <thead><tr><th scope="col">Country</th><th scope="col">Shipping state / region</th><th scope="col">Orders with matching IDs</th><th scope="col">Order value before refunds</th></tr></thead>
            <tbody>{result.summary.regions.filter(region => region.accountId === account).sort((a, b) => b.orders - a.orders).map((region, index) => <tr key={index}>
              <td>{region.country ?? "Unavailable"}</td><td>{region.region ?? "Unavailable"}</td><td>{region.orders}</td><td>{money(region.value, result.currency)}</td>
            </tr>)}</tbody>
          </table></div> : <p>No matched orders for this account.</p>}
        </section>
                }
            ]} finish={<Link className="button" href={dateHref("/ads/campaign-review", selection, { account })} prefetch={false}>Review campaigns with this context</Link>}/>
      </>}
    </main>
  </div>;
}
