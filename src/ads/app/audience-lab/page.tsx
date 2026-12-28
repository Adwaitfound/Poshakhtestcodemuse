import Link from "next/link";
import { requireOperator } from "../../lib/auth";
import AudienceLab from "./testing-lab";
export const dynamic = "force-dynamic";
export default async function AudienceLabPage() {
    await requireOperator();
    return <div className="explorer-shell"><header className="topbar">
    <Link href="/ads">Dashboard</Link><span>Audience &amp; Creative Testing Lab</span><Link href="/ads/test-scale">Test &amp; Scale</Link>
  </header><main><AudienceLab /></main></div>;
}
