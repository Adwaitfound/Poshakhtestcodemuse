import { metricGuide } from "../lib/metric-guide";
export default function MetricHelp({ attribution = "7-day click / 1-day view attribution" }: {
    attribution?: string;
} = {}) {
    return <details className="metric-help">
    <summary>What do these ad numbers mean?</summary>
    <dl>{Object.values(metricGuide).map(metric => <div key={metric.label}>
      <dt>{metric.label}</dt><dd>{metric.definition}</dd>
    </div>)}</dl>
    <p className="fine">Meta reporting here uses {attribution}, impression dates and the account time zone. Today is incomplete. Missing data is not zero; access alone does not verify tracking. Compare like dates and attribution; do not add overlapping accounts or treat ID-matched Shopify orders as ad-attributed sales.</p>
  </details>;
}
