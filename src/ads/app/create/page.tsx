import { adsEnvironment } from "@/ads/environment";
import { adsLedgerConfigured,openAdsLedger } from "@/ads/ledger";
import Link from "next/link";
import { requireOperator } from "../../lib/auth";
import { creationAccounts,creationToken } from "../../lib/campaign-create";
import { listCompleteJobs } from "../../lib/complete-ledger";
import { fetchCreationAssets } from "../../lib/creation-assets";
import { signOut } from "../actions";
import GuidedSteps from "../guided-steps";
import AssetChoices from "./asset-choices";
import AutomaticPlan from "./automatic-plan";
import CancelUnsubmitted from "./cancel-unsubmitted";
import CatalogCheck from "./catalog-check";
import CompleteCreateForm from "./complete-create-form";
import CompleteDraftForm from "./complete-draft";
import CreateForm from "./create-form";
import PermissionCheck from "./permission-check";
import PostExpansion from "./post-expansion";
import PostLaunch from "./post-launch";
import RetryStep from "./retry-step";
import StorefrontBrowser from "./storefront-browser";
import VerifyStep from "./verify-step";
export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export default async function CreatePage({ searchParams }: {
    searchParams: Promise<{
        assetsAccount?: string;
    }>;
}) {
    await requireOperator();
    const { assetsAccount } = await searchParams;
    const enabled = adsEnvironment().ADS_CREATION_ENABLED === "true" && !!creationToken(adsEnvironment()) && adsLedgerConfigured();
    const completeEnabled = adsEnvironment().ADS_COMPLETE_CREATION_ENABLED === "true" && !!creationToken(adsEnvironment()) && adsLedgerConfigured();
    const activationEnabled = adsEnvironment().ADS_ACTIVATION_ENABLED === "true" && !!creationToken(adsEnvironment()) && adsLedgerConfigured();
    let assets: Awaited<ReturnType<typeof fetchCreationAssets>> | null = null;
    let assetError = "";
    let jobs: Awaited<ReturnType<typeof listCompleteJobs>> = [], ledgerError = "";
    let postLaunchIds: string[] = [];
    if (adsLedgerConfigured()) {
        try {
            const db = await openAdsLedger();
            try {
                const table = (await db.prepare("SELECT table_name AS name FROM information_schema.tables WHERE table_schema='ads_control' AND table_name='complete_campaign_jobs'").get());
                if (table)
                    jobs = (await listCompleteJobs(db));
                const postTable = (await db.prepare("SELECT table_name AS name FROM information_schema.tables WHERE table_schema='ads_control' AND table_name='post_launch_jobs'").get());
                if (postTable)
                    postLaunchIds = (await db.prepare("SELECT id FROM post_launch_jobs ORDER BY ledger_sequence DESC LIMIT 10").all()).map(row => {
                        if (typeof row.id !== "string")
                            throw new Error("Invalid existing-post launch ledger.");
                        return row.id;
                    });
            }
            finally {
                (await db.close());
            }
        }
        catch (issue) {
            console.error("Complete campaign ledger read failed", { type: issue instanceof Error ? issue.name : "Unknown" });
            ledgerError = "The creation ledger could not be read. Check the shared approval ledger before starting another request.";
        }
    }
    if (assetsAccount !== undefined) {
        try {
            if (typeof assetsAccount !== "string" || !creationAccounts.some(id => id === assetsAccount))
                throw new Error("Choose an approved account.");
            const token = creationToken(adsEnvironment());
            if (!token)
                throw new Error("The Meta creation connection is not configured.");
            assets = await fetchCreationAssets({ token, version: "v27.0", ids: [...creationAccounts] }, assetsAccount);
        }
        catch (issue) {
            console.error("Campaign asset discovery failed", { type: issue instanceof Error ? issue.name : "Unknown" });
            assetError = issue instanceof Error ? issue.message : "Asset discovery failed.";
        }
    }
    return <div className="explorer-shell"><header className="topbar"><Link href="/ads">← Dashboard</Link><span>Campaign setup &amp; approved launch</span>
    <form action={signOut}><button className="text-button">Sign out</button></form></header>
    <main className="creation-page"><div className="creation-hero">
      <p className="eyebrow">CAMPAIGN SETUP / YOU APPROVE EVERY CHANGE</p>
      <h1>Set up a campaign, step by step.</h1>
      <p>Check your connection, choose a plan, then review it. Creating paused ads and approving spending are always separate actions.</p>
      <p className="notice">Ten-ad-set audience tests are planning-only. <Link href="/ads/test-scale" prefetch={false}>Plan that test in Test &amp; Scale</Link>.</p>
    </div>
      {ledgerError && <p className="error" role="alert">{ledgerError}</p>}
      <GuidedSteps label="Campaign setup steps" steps={[
            { title: "Check connection", description: "Check what is enabled and whether Meta can access your Page. Never paste tokens into the app or chat.", content: <>
      <section className="card" aria-label="Campaign setup status">
        <h3>New campaign actions</h3>
        <p><span className="badge">{completeEnabled && !ledgerError ? "Full paused creation configured" : "Full paused creation disabled"}</span>{" "}
          <span className="badge">{activationEnabled && !ledgerError ? "Activation gate configured" : "Activation disabled"}</span></p>
        <p className="fine">These gates control new actions here; they do not describe or change any existing live campaign.</p>
        <details className="advanced-details"><summary>Other setup options &amp; their status</summary>
        <div className="creation-overview">
        <article className="card setup-status"><span className={`badge ${enabled ? "good" : "warning"}`}>{enabled ? "Configured" : "Not configured"}</span><h2>Campaign shell</h2><p>A paused campaign container only. No ad set, budget or ad.</p><a href="#shell">Open shell setup →</a></article>
        <article className="card setup-status"><span className={`badge ${completeEnabled && !ledgerError ? "warning" : ""}`}>{completeEnabled && !ledgerError ? "Experimental" : "Disabled"}</span><h2>Complete campaign</h2><p>Campaign + ad set + existing creative. Experimental and not live-tested.</p><a href="#full-creation">View setup →</a></article>
        <article className="card setup-status"><span className="badge">{activationEnabled ? "Experimental" : "Launch disabled"}</span><h2>Existing-post test</h2><p>PoshakhINR Page-post reuse, paused creation and separately approved activation. New media uploads are not available.</p><a href="#poshakhinr-launch">Review PoshakhINR test →</a></article>
        </div></details>
      </section>
      <section className="card setup-guide" id="permissions"><div>
        <p className="eyebrow">CONNECTION CHECK</p><h2>Prepare your Meta Page</h2>
        <p>Meta lists <strong>pages_read_engagement</strong> and <strong>ads_management</strong> for video-ad creatives. Your system user also needs access to the Page and ad account. Permissions alone do not enable uploads in this app.</p>
        <PermissionCheck />
        <details><summary>How to get the missing permission</summary>
          <ol>
            <li>Open <a href="https://business.facebook.com/settings" target="_blank" rel="noopener noreferrer">Meta Business Settings ↗</a>, then choose the correct business portfolio and go to <strong>Users → System users → Poshakh_Ads</strong>.</li>
            <li>Check assigned assets include <strong>Poshakh - Pune</strong> and the ad account you intend to use. Page access and token permissions are separate.</li>
            <li>Choose <strong>Generate new token</strong>, select the same Meta app and look for <strong>pages_read_engagement</strong>. Preserve the permissions your existing integration needs, including <strong>ads_management</strong>. Meta may require app access or review before a permission appears.</li>
            <li>Save the new token privately. Do not paste it into chat. Configure the local creation connection securely and restart the app, then run this check again. Changing a token can affect existing reporting if it is shared.</li>
          </ol>
          <p className="fine">If the permission is unavailable, check your app&apos;s permissions and app-review status in Meta for Developers; do not grant unrelated permissions. Meta&apos;s <a href="https://developers.facebook.com/documentation/ads-commerce/marketing-api/guides/videoads/" target="_blank" rel="noopener noreferrer">video-ad requirements ↗</a> and <a href="https://developers.facebook.com/documentation/ads-commerce/marketing-api/collaborative-ads/managed-partner-ads/api-guide/prerequisites/generate-access-token-system-user/" target="_blank" rel="noopener noreferrer">system-user token guide ↗</a> provide details.</p>
        </details>
      </div></section>
      <details className="card" id="assets" open={assetsAccount !== undefined}><summary>Check available Pages and pixels</summary>
        <p>Read-only lookup. Returned assets still need eligibility checks.</p>
        <form method="get"><label>Account<select name="assetsAccount" defaultValue={assetsAccount ?? creationAccounts[0]}>
          {creationAccounts.map(id => <option key={id} value={id}>Account ending {id.slice(-4)}</option>)}
        </select></label><button type="submit">Check assets</button></form>
        {assetError && <p className="error" role="alert">{assetError}</p>}
        {assets && assetsAccount && <><AssetChoices kind="pixel" account={assetsAccount} result={assets.pixels}/><AssetChoices kind="Page" account={assetsAccount} result={assets.pages}/>
          {assets.pages.status === "connected" && assets.pages.assets.length === 0 && <p className="notice">No Page returned. Check assigned Page access and token permissions before using it.</p>}</>}
      </details>
      </> },
            { title: "Choose products & plan", description: "Review your products and draft locally. Preparing a plan does not create ads.", content: <>
        <StorefrontBrowser />
        <div className="card"><h3>Choose your next approach</h3>
          <p>For three products and ten audiences, use the planning-only testing lab. To reuse Pichwai V1, continue to Review &amp; approve. Other existing creatives use the optional full-campaign form there.</p>
          <Link className="button secondary" href="/ads/test-scale" prefetch={false}>Plan a multi-audience test</Link>
        </div>
        <details className="card"><summary>Optional: investigate an all-products catalog plan</summary><AutomaticPlan /></details>
        <details className="card"><summary>Optional: catalog eligibility checks</summary><CatalogCheck /></details>
        <details className="card"><summary>Optional: saved full-campaign draft</summary><CompleteDraftForm /></details>
      </> },
            { title: "Review & approve", description: "Review exact settings. Any enabled creation makes paused objects; activation needs its own approval.", content: <>
        <PostLaunch creationEnabled={completeEnabled && !ledgerError} activationEnabled={activationEnabled && !ledgerError} recentIds={postLaunchIds}/>
        <details className="card"><summary>Add creatives to an existing PoshakhINR test</summary>
          <PostExpansion creationEnabled={completeEnabled && !ledgerError} activationEnabled={activationEnabled && !ledgerError} recentIds={postLaunchIds}/>
        </details>
        <details className="card" id="full-creation"><summary>Other option: set up a full campaign with an existing creative</summary>
          <CompleteCreateForm enabled={completeEnabled && !ledgerError}/>
        </details>
        <details id="shell" className="card"><summary>Advanced: create an empty campaign shell</summary>
          <p>A paused container only. It has no ad set, budget or ad and cannot run on its own.</p><CreateForm enabled={enabled}/>
        </details>
      </> },
            { title: "Check request status", description: "Inspect recorded outcomes. Unknown outcomes must be investigated, not blindly retried.", content: <>
      <section className="card audience-section" id="activity"><h2>Recent full-creation requests</h2>
        <p>Pending means the outcome may be unknown, including after a timeout or app interruption. Check Ads Manager and the shared approval ledger; do not retry blindly.</p>
        {ledgerError && <p className="error" role="alert">{ledgerError}</p>}
        {!ledgerError && jobs.length === 0 && <p>No full-creation requests recorded in the shared approval ledger.</p>}
        {jobs.map(job => <article key={job.id}><p>Request {job.id} · Account ending {job.account.slice(-4)} · {job.createdAt}</p>
          {job.steps.length ? <ul>{job.steps.map(row => <li key={String(row.step)}>{String(row.step)}: {String(row.status)}{row.object_id ? ` · Meta ID ${String(row.object_id)}` : ""}
            {row.status === "pending" && typeof row.object_id === "string" && typeof row.step === "string" && <VerifyStep jobId={job.id} step={row.step}/>}
            {row.status === "pending" && row.object_id === null && (row.step === "campaign" || row.step === "adset" || row.step === "ad") && typeof row.request === "string" &&
                                    <RetryStep jobId={job.id} step={row.step} request={row.request} enabled={completeEnabled && !ledgerError}/>}</li>)}</ul> : job.resolution
                            ? <p>Cancelled before submission · {String(job.resolution.resolved_at)}</p>
                            : <><p>No steps recorded. This request can be cancelled in the shared approval ledger if you no longer want it submitted.</p><CancelUnsubmitted jobId={job.id}/></>}</article>)}
      </section>
      <p><a href="#poshakhinr-launch">Load an existing Page-post request in Review &amp; approve</a>. Open its recovery section to read the persistent ledger.</p>
      </> }
        ]} finish={<Link href="/ads/campaign-review" prefetch={false} className="button">Back to reviewing ads</Link>}/>
    </main></div>;
}
