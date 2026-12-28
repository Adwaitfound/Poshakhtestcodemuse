import { adsEnvironment } from "@/ads/environment";
import { requireOperator } from "../../lib/auth";
import { selectDates } from "../../lib/dates";
import { metaConfig } from "../../lib/meta";
import { reportNavigationHref } from "../../lib/report-context";
import InsightsClient from "../insights-client";
import ProductShortlist from "../product-shortlist";
export const dynamic = "force-dynamic";
export const maxDuration = 60;
export default async function InsightsPage() {
    await requireOperator();
    const config = metaConfig(adsEnvironment());
    const accounts = config?.ids.map(id => ({ id, name: `Meta account ending ${id.slice(-4)}` })) ?? [];
    const initialAccount = accounts[0]?.id ?? "";
    const selection = selectDates({ range: "30d" });
    const end = selection.period!.until, start = new Date(`${end}T00:00:00Z`);
    start.setUTCDate(start.getUTCDate() - 29);
    const since = start.toISOString().slice(0, 10);
    return <div className="workspace">
    <header className="topbar"><a href={reportNavigationHref("/ads", null)}>← Dashboard</a><span>Better decisions / read only</span></header>
    <InsightsClient accounts={accounts} initialAccount={initialAccount} since={since} until={end}/>
    <ProductShortlist since={since} until={end}/>
  </div>;
}
