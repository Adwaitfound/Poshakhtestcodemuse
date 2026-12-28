"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect,useState } from "react";
import { extraTools,journeySection,mainJourney } from "../lib/app-journey";
import { readReportContext,reportContextEvent,reportContextKey,reportNavigationHref,type ReportContext } from "../lib/report-context";
export default function AppNavigation() {
    const pathname = usePathname();
    const [context, setContext] = useState<ReportContext | null>(null), [filterError, setFilterError] = useState("");
    useEffect(() => {
        function load() {
            try {
                const raw = localStorage.getItem(reportContextKey);
                setContext(raw === null ? null : readReportContext(JSON.parse(raw)));
                setFilterError("");
            }
            catch {
                console.error("Report filter storage could not be read");
                setContext(null);
                setFilterError("Saved filters unavailable. Links use defaults; choose dates and account again.");
            }
        }
        load();
        window.addEventListener(reportContextEvent, load);
        const changed = (event: StorageEvent) => { if (event.key === reportContextKey || event.key === null)
            load(); };
        window.addEventListener("storage", changed);
        return () => { window.removeEventListener(reportContextEvent, load); window.removeEventListener("storage", changed); };
    }, [pathname]);
    if (pathname === "/ads/login")
        return null;
    const section = journeySection(pathname);
    const tool = extraTools.find(item => item.href === pathname);
    return <div className="app-navigation">
    <div className="app-navigation-inner">
      <Link href={reportNavigationHref("/ads", context)} prefetch={false} className="simple-brand"><span className="brand-mark">P</span><strong>Poshakh Ads</strong></Link>
      <nav aria-label="Main navigation">
        {mainJourney.map(item => <Link key={item.href} href={reportNavigationHref(item.href, context)} prefetch={false} aria-current={section === item.href ? "page" : undefined}>{item.label}</Link>)}
      </nav>
      <details className="more-tools" key={pathname}>
        <summary>More tools</summary>
        <nav aria-label="More tools">{extraTools.filter(item => !["/ads/campaign-budget", "/ads/campaign-pause"].includes(item.href)).map(item => <Link key={item.href} href={reportNavigationHref(item.href, context)} prefetch={false} aria-current={pathname === item.href ? "page" : undefined}>{item.label}</Link>)}
          <Link href="/ads/#connections" prefetch={false}>Connections & tracking</Link>
          <a href="https://app.poshakhfabrics.com" target="_blank" rel="noopener noreferrer">Open billing app</a>
        </nav>
      </details>
    </div>
    {context && <p className="shared-filter-note">Report links keep {context.range === "custom" ? `${context.since} to ${context.until}` : context.range} dates{context.account ? ` / account ending ${context.account.slice(-4)}` : ""}. Comparison and planning use their own settings.</p>}
    {filterError && <p className="error" role="alert">{filterError}</p>}
    {tool && !["/ads/audience", "/ads/audience-lab", "/ads/scenarios", "/ads/order-matches", "/ads/insights"].includes(pathname) && <ol className="tool-guidance" aria-label={`${tool.label} steps`}>
      {tool.steps.map((step, index) => <li key={step}><span>{index + 1}</span>{step}</li>)}
    </ol>}
  </div>;
}
