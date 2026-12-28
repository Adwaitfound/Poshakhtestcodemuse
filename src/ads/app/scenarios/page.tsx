import { adsEnvironment } from "@/ads/environment";
import Link from "next/link";
import { requireOperator } from "../../lib/auth";
import { dateHref,selectDates,type DateParams } from "../../lib/dates";
import { metaConfig,resolveMetaPeriod } from "../../lib/meta";
import { metricGuide } from "../../lib/metric-guide";
import { reportingPeriod,type Period } from "../../lib/reporting";
import { fetchIndiaHistory,fetchScenarioAccount,previousPeriod,type HistoryResult } from "../../lib/scenarios";
import { signOut } from "../actions";
import DateSelector from "../date-selector";
import GuidedSteps from "../guided-steps";
import MetricHelp from "../metric-help";
import ObjectDetails from "../object-details";
import ScenarioCalculator from "./scenario-calculator";
export const dynamic = "force-dynamic";
export const maxDuration = 60;
async function loadPeriod(config: NonNullable<ReturnType<typeof metaConfig>>, id: string, period: Period): Promise<HistoryResult> {
    try {
        return { status: "connected", data: await fetchIndiaHistory(config, id, period) };
    }
    catch (issue) {
        console.error("Meta historical scenario failed", { type: issue instanceof Error ? issue.name : "Unknown" });
        const message = issue instanceof Error && !["TypeError", "SyntaxError", "TimeoutError", "AbortError"].includes(issue.name)
            ? issue.message : "Meta could not be reached or returned invalid data.";
        return { status: "error", message };
    }
}
export default async function Scenarios({ searchParams }: {
    searchParams: Promise<DateParams & {
        account?: string;
    }>;
}) {
    await requireOperator();
    const params = await searchParams;
    let config: ReturnType<typeof metaConfig> = null;
    let account: Awaited<ReturnType<typeof fetchScenarioAccount>> | null = null;
    let accountId = "";
    let periods: HistoryResult[] = [];
    let error = "";
    let selection = selectDates({});
    let recent = reportingPeriod();
    try {
        selection = selectDates(params);
        config = metaConfig(adsEnvironment());
        if (!config)
            throw new Error("Meta is not configured. Configure read-only access first.");
        accountId = params.account === undefined ? config.ids[0] ?? "" : params.account;
        if (typeof accountId !== "string" || !config.ids.includes(accountId))
            throw new Error("Select one of the configured accounts.");
        recent = await resolveMetaPeriod(config, accountId, selection.period);
        [account, periods] = await Promise.all([
            fetchScenarioAccount(config, accountId),
            Promise.all([loadPeriod(config, accountId, recent), ...(selection.period ? [loadPeriod(config, accountId, previousPeriod(recent))] : [])])
        ]);
    }
    catch (issue) {
        console.error("Scenario page failed", { type: issue instanceof Error ? issue.name : "Unknown" });
        error = issue instanceof Error && !["TypeError", "SyntaxError", "TimeoutError", "AbortError"].includes(issue.name)
            ? issue.message : "Meta could not be reached or returned invalid data. Retry and check the connection.";
    }
    const histories = periods.flatMap(result => result.status === "connected" ? [result.data] : []);
    const money = (value: number, currency: string) => new Intl.NumberFormat("en-IN", { style: "currency", currency, maximumFractionDigits: 2 }).format(value);
    return <div className="explorer-shell">
    <header className="topbar"><Link href={dateHref("/ads", selection)}>← Dashboard</Link><span>Read-only historical scenarios</span><form action={signOut}><button className="text-button">Sign out</button></form></header>
    <main>
      <p className="eyebrow">INDIA / HISTORICAL ACCOUNT DATA</p><h1>What past performance suggests</h1>
      <p className="muted">Compare the selected period with the immediately preceding period of equal length and explore hypothetical spend. Lifetime shows one period only. This is not a forecast or a recommendation to spend.</p>
      <DateSelector key={`${selection.range}-${selection.period?.since ?? ""}-${selection.period?.until ?? ""}`} selection={selection} account={accountId || undefined}/>
      <MetricHelp />
      {config && <div className="explorer-tabs" aria-label="Select ad account">
        {config.ids.map(id => <Link prefetch={false} key={id} href={dateHref("/ads/scenarios", selection, { account: id })} className={`button ${accountId === id ? "" : "secondary"}`}>Account ending {id.slice(-4)}</Link>)}
      </div>}
      <div className="notice"><strong>Tracking is not verified.</strong> Meta-attributed website purchases may be missing, duplicated or delayed. Past results do not guarantee future ROAS or sales; the two historical endpoints are not a prediction interval. No campaigns or budgets are changed.</div>
      {error && <p className="error" role="alert">{error}</p>}
      {account && <>
        <p className="fine explorer-context">{account.name} / {account.currency} / {account.timezone}. India delivery only; 7-day click / 1-day view, impression-date reporting. Account-level campaign mix may include non-sales campaigns and retargeting.</p>
        <ObjectDetails account={accountId}/>
        <GuidedSteps label="Historical scenario steps" steps={[
                { title: "Check past results", description: "Review the selected period and the preceding equal-length period. Missing metrics cannot support a scenario.", content: <div className="two-column audience-section">
          {periods.map((result, index) => <article className="card" key={index}>
            <p className="eyebrow">{index === 0 ? "SELECTED PERIOD" : "PREVIOUS EQUAL-LENGTH PERIOD"}</p>
            {result.status === "error" ? <p className="error" role="alert">Period unavailable: {result.message}</p> : <>
              <h3>{result.data.period.since} to {result.data.period.until}</h3>
              <dl className="explorer-metrics">
                <div><dt>{metricGuide.spend.label}</dt><dd>{money(result.data.spend, account.currency)}</dd></div>
                <div><dt>{metricGuide.purchases.label}</dt><dd>{result.data.purchases === null ? "Unavailable" : result.data.purchases.toLocaleString("en-IN")}</dd></div>
                <div><dt>{metricGuide.value.label}</dt><dd>{result.data.value === null ? "Unavailable" : money(result.data.value, account.currency)}</dd></div>
                <div><dt>{metricGuide.roas.label}</dt><dd>{result.data.spend > 0 && result.data.value !== null ? `${(result.data.value / result.data.spend).toFixed(2)}x` : "Unavailable"}</dd></div>
                <div><dt>{metricGuide.cpa.label}</dt><dd>{result.data.purchases && result.data.purchases > 0 ? money(result.data.spend / result.data.purchases, account.currency) : "Unavailable"}</dd></div>
              </dl>
              <p className="fine">{result.data.purchases === null ? "Meta did not return this purchase action; missing data is not zero." : result.data.purchases < 20 ? "Limited evidence: fewer than 20 purchases." : "20 or more purchases does not establish statistical reliability."}</p>
            </>}
          </article>)}
        </div>
                },
                { title: "Explore assumptions", description: "Enter hypothetical spending and check the illustration. Nothing here changes a budget or predicts sales.", content: <>
        {selection.period ? <div className="audience-section"><ScenarioCalculator histories={histories} currency={account.currency}/></div>
                            : <p className="notice">Lifetime has no earlier equivalent period, so no two-period scenario is calculated.</p>}
        <p className="fine explorer-context">Date choices use UTC calendar days; Meta interprets these dates in the account time zone. Today is incomplete. Calculations reflect all India-delivered account campaigns, not the specific future creative or product. There is no order-level reconciliation, no cross-account deduplication and no automated spending.</p>
        </> }
            ]} finish={<Link className="button" href="/ads/test-scale" prefetch={false}>Review a test or growth plan</Link>}/>
      </>}
    </main>
  </div>;
}
