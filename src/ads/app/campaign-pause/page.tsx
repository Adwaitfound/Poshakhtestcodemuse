import { adsEnvironment } from "@/ads/environment";
import { adsLedgerConfigured } from "@/ads/ledger";
import Link from "next/link";
import { requireOperator } from "../../lib/auth";
import { creationToken } from "../../lib/campaign-create";
import { fetchPauseSnapshot,validatePauseTarget } from "../../lib/campaign-pause";
import { signOut } from "../actions";
import PauseForm from "./pause-form";
export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export default async function CampaignPausePage({ searchParams }: {
    searchParams: Promise<{
        account?: string;
        campaign?: string;
    }>;
}) {
    await requireOperator();
    const params = await searchParams;
    let snapshot: Awaited<ReturnType<typeof fetchPauseSnapshot>> | null = null;
    let error = "";
    try {
        if (typeof params.account !== "string" || typeof params.campaign !== "string")
            throw new Error("Open a campaign from the campaign review page.");
        validatePauseTarget(params.account, params.campaign);
        const token = creationToken(adsEnvironment());
        if (!token)
            throw new Error("The Meta creation connection is not configured.");
        snapshot = await fetchPauseSnapshot({ token, version: "v27.0" }, params.account, params.campaign);
    }
    catch (issue) {
        console.error("Campaign pause review unavailable", { type: issue instanceof Error ? issue.name : "Unknown" });
        error = issue instanceof Error && !["TypeError", "SyntaxError", "TimeoutError", "AbortError"].includes(issue.name)
            ? issue.message : "Meta could not verify this campaign. Retry and check the connection.";
    }
    const enabled = adsEnvironment().ADS_CAMPAIGN_PAUSE_ENABLED === "true" && !!creationToken(adsEnvironment()) &&
        adsLedgerConfigured();
    return <div className="explorer-shell"><header className="topbar"><Link href="/ads/campaign-review">← Campaign review</Link><span>Review campaign pause</span>
    <form action={signOut}><button className="text-button">Sign out</button></form></header>
    <main><p className="eyebrow">META / EXPLICIT APPROVAL REQUIRED</p><h1>Review a campaign pause</h1>
      {error && <><p className="error" role="alert">{error}</p><p>Nothing can be submitted without a verified target. <Link href="/ads/campaign-review" prefetch={false}>Return to Review ads</Link>, select the named campaign and reopen its pause review. Resolve connection errors before trying again.</p></>}
      {snapshot && <PauseForm snapshot={snapshot} enabled={enabled}/>}
    </main></div>;
}
