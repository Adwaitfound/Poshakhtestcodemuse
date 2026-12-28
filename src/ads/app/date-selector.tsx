"use client";
import { usePathname,useRouter,useSearchParams } from "next/navigation";
import { useEffect,useState } from "react";
import { selectDates,type DateSelection } from "../lib/dates";
import { readReportContext,reportContextEvent,reportContextKey } from "../lib/report-context";
export default function DateSelector({ selection, account }: {
    selection: DateSelection;
    account?: string;
}) {
    const router = useRouter();
    const pathname = usePathname();
    const params = useSearchParams();
    const [range, setRange] = useState(selection.range);
    const [since, setSince] = useState(selection.period?.since ?? "");
    const [until, setUntil] = useState(selection.period?.until ?? "");
    const [storageError, setStorageError] = useState("");
    const currentAccount = account ?? params.get("account") ?? undefined;
    const applied = JSON.stringify({ range: selection.range, ...(selection.range === "custom" && selection.period ? selection.period : {}) });
    const urlDates = JSON.stringify({ range: params.get("range") ?? undefined, since: params.get("since") ?? undefined, until: params.get("until") ?? undefined });
    useEffect(() => {
        try {
            selectDates(JSON.parse(urlDates));
        }
        catch (issue) {
            console.error("Invalid URL dates were not saved", { type: issue instanceof Error ? issue.name : "Unknown" });
            setStorageError("These URL dates are invalid. Your last valid report filters were kept. Choose valid dates and Apply dates to continue.");
            return;
        }
        try {
            const saved = localStorage.getItem(reportContextKey);
            let priorAccount: string | undefined;
            if (!currentAccount && saved)
                priorAccount = readReportContext(JSON.parse(saved)).account;
            const candidate = currentAccount ?? priorAccount;
            const context = readReportContext({ ...JSON.parse(applied), ...(candidate ? { account: candidate } : {}) });
            localStorage.setItem(reportContextKey, JSON.stringify(context));
            setStorageError("");
            window.dispatchEvent(new Event(reportContextEvent));
        }
        catch {
            console.error("Report filters could not be saved");
            setStorageError("Could not carry these filters. This report is unchanged. Open Review ads and choose an account and dates to replace invalid saved filters. If browser storage is blocked, enable it for this app.");
        }
    }, [applied, currentAccount, urlDates]);
    return <form className="card date-controls" onSubmit={event => {
            event.preventDefault();
            const query = new URLSearchParams(params.toString());
            query.set("range", range);
            if (range === "custom") {
                query.set("since", since);
                query.set("until", until);
            }
            else {
                query.delete("since");
                query.delete("until");
            }
            router.push(`${pathname}?${query.toString()}`);
        }}>
    <label>Reporting dates<select value={range} onChange={event => setRange(event.target.value as DateSelection["range"])}>
      <option value="today">Today</option><option value="yesterday">Yesterday</option>
      <option value="7d">Last 7 completed days</option><option value="30d">Last 30 completed days</option>
      <option value="90d">Last 90 completed days</option><option value="lifetime">Lifetime (Meta)</option><option value="custom">Custom dates</option>
    </select></label>
    {range === "custom" && <><label>Start date<input type="date" required value={since} onChange={event => setSince(event.target.value)}/></label>
      <label>End date<input type="date" required value={until} onChange={event => setUntil(event.target.value)}/></label></>}
    <button type="submit">Apply dates</button>
    {storageError && <p className="error" role="alert">{storageError}</p>}
    <details className="date-help"><summary>About these dates</summary>
      <p className="fine">Dates use UTC calendar days; Meta interprets them in the account time zone and Shopify uses UTC. Today is incomplete. Lifetime ends yesterday and starts when each account was created.</p>
    </details>
  </form>;
}
