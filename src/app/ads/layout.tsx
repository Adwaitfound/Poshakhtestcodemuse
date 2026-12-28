import type { Metadata } from "next";
import Link from "next/link";
import { requireOperator } from "@/ads/lib/auth";
import AppNavigation from "@/ads/app/app-navigation";
import "@/ads/ads.css";

export const metadata: Metadata = {
  title: "Ads Command | Poshakh",
  robots: { index: false, follow: false },
};

export default async function AdsLayout({ children }: { children: React.ReactNode }) {
  await requireOperator();
  return <div className="ads-workspace">
    <div style={{ padding: "12px 24px", background: "#084734", color: "white" }}>
      <Link href="/" style={{ color: "white" }}>Back to Poshakh</Link>
    </div>
    <AppNavigation />
    {children}
  </div>;
}
