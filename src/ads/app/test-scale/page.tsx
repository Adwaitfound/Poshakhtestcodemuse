import Link from "next/link";
import { requireOperator } from "../../lib/auth";
import TestScale from "./workspace";
export const dynamic = "force-dynamic";
export default async function TestScalePage() {
    await requireOperator();
    return <div className="explorer-shell"><header className="topbar"><Link href="/ads">Dashboard</Link>
    <span>Test &amp; Scale / reviewed decisions</span><Link href="/ads/campaign-review">Campaign review</Link></header>
    <main><TestScale /></main></div>;
}
