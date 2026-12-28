import { adsEnvironment } from "@/ads/environment";
import { adsLedgerConfigured } from "@/ads/ledger";
import Link from "next/link";
import { requireOperator } from "../../lib/auth";
import { fetchBudgetSnapshot } from "../../lib/campaign-budget";
import { creationToken } from "../../lib/campaign-create";
import { signOut } from "../actions";
import BudgetForm from "./budget-form";
export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export default async function CampaignBudgetPage({ searchParams }: {
    searchParams: Promise<{
        account?: string;
        campaign?: string;
    }>;
}) {
    await requireOperator();
    const params = await searchParams;
    let snapshot: Awaited<ReturnType<typeof fetchBudgetSnapshot>> | null = null, error = "";
    try {
        if (typeof params.account !== "string" || typeof params.campaign !== "string")
            throw new Error("Open a campaign from campaign review.");
        const token = creationToken(adsEnvironment());
        if (!token)
            throw new Error("The Meta creation connection is not configured.");
        snapshot = await fetchBudgetSnapshot({ token, version: "v27.0" }, params.account, params.campaign);
    }
    catch (issue) {
        console.error("Campaign budget review unavailable", { type: issue instanceof Error ? issue.name : "Unknown" });
        error = issue instanceof Error && !["TypeError", "SyntaxError", "AbortError", "TimeoutError"].includes(issue.name) ? issue.message : "Meta could not verify this campaign budget.";
    }
    const enabled = adsEnvironment().ADS_CAMPAIGN_BUDGET_ENABLED === "true" && !!creationToken(adsEnvironment()) && adsLedgerConfigured();
    return <div className="explorer-shell"><header className="topbar"><Link href="/ads/campaign-review">← Campaign review</Link><span>Review campaign budget</span>
    <form action={signOut}><button className="text-button">Sign out</button></form></header>
    <main><p className="eyebrow">META / EXPLICIT APPROVAL REQUIRED</p><h1>Review a daily budget change</h1>
      {error && <><p className="error" role="alert">{error}</p><p>Nothing can be submitted without a verified target. <Link href="/ads/campaign-review" prefetch={false}>Return to Review ads</Link>, select the named campaign and reopen its budget review. Resolve connection errors before trying again.</p></>}{snapshot && <BudgetForm snapshot={snapshot} enabled={enabled}/>}
    </main></div>;
}
