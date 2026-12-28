import { dateHref,type DateSelection } from "./dates";
import type { AccountReport,Connection,Period,ShopifyReport } from "./reporting";
type AccountEvidence = Connection<AccountReport & {
    period: Period;
}>;
export type DailyPriority = {
    title: string;
    reason: string;
    source: string;
    href: string;
    action: string;
};
export function dailyPriorities(meta: AccountEvidence[], shopify: Connection<ShopifyReport>, selection: DateSelection): DailyPriority[] {
    const priorities: DailyPriority[] = [];
    const accounts = meta.flatMap(result => result.status === "connected" ? [result.data] : []);
    const dates = selection.period ? `${selection.period.since} to ${selection.period.until}` : "account-specific lifetime periods";
    const maturity = selection.range === "today" ? " Today is incomplete." : "";
    if (meta.length !== 3 || meta.some(result => result.status !== "connected") || shopify.status !== "connected") {
        priorities.push({ title: "Check missing data", reason: `${accounts.length} of 3 Meta accounts reporting; Shopify ${shopify.status === "connected" ? "connected" : "unavailable"}. Missing results are not zero.`,
            source: `Connection checks for ${dates}.${maturity}`, href: "/ads/#connections", action: "Check connections" });
    }
    const spending = accounts.filter(account => account.spend > 0).sort((a, b) => b.spend - a.spend || a.id.localeCompare(b.id));
    const noPurchases = spending.find(account => account.purchases === 0);
    if (noPurchases) {
        priorities.push({ title: `Check purchases in ${noPurchases.name}`,
            reason: "Spend was reported but no website purchases were reported. Inspect tracking and the campaigns involved before changing delivery.",
            source: `${noPurchases.period.since} to ${noPurchases.period.until}; Meta 7-day click / 1-day view, account time zone.${maturity}`,
            href: dateHref("/ads/campaign-review", selection, { account: noPurchases.id }), action: "Review these ads" });
    }
    const candidate = spending.find(account => account.id !== noPurchases?.id);
    if (candidate) {
        priorities.push({ title: `Review ${candidate.name}`,
            reason: "This is the highest-spend remaining reporting account, not a recommended winner. Review campaign mix, recent results and costs before a new test.",
            source: `${candidate.period.since} to ${candidate.period.until}; ${candidate.purchases} Meta-attributed website purchases. Not verified profit.${maturity}`,
            href: dateHref("/ads/campaign-review", selection, { account: candidate.id }), action: "Review performance" });
    }
    if (priorities.length < 3 && accounts.length > 0) {
        priorities.push({ title: "Check what a sale can cost", reason: "Scaling needs your margins and independently verified tracking. Reporting access alone does not establish either.",
            source: `Review checklist for ${dates}; no profitability or tracking certification.`, href: "/ads/#economics", action: "Review my costs" });
    }
    return priorities.slice(0, 3);
}
