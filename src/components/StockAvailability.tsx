"use client";

import { useEffect, useState } from "react";
import type { AvailabilityBySize, AvailabilitySnapshot } from "@/lib/stock-availability";
import { createReadPollingPolicy } from "@/lib/read-polling";

export function useStockAvailability(refreshKey?: unknown) {
  const [products, setProducts] = useState<AvailabilitySnapshot | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    let active = true;
    const polling = createReadPollingPolicy(30000);
    let controller: AbortController | undefined;
    const refresh = async () => {
      if (!polling.start(document.visibilityState === "visible")) return;
      controller = new AbortController();
      const timeout = window.setTimeout(() => controller?.abort(), 10000);
      try {
        const response = await fetch("/api/inventory/availability", { credentials: "include", cache: "no-store", signal: controller.signal });
        const result = await response.json();
        if (!response.ok) throw new Error(result.error || "Availability unavailable");
        if (active) { setProducts(result.products); setError(""); }
        polling.success();
      } catch {
        polling.failure();
        if (active) { setProducts(null); setError("Availability unavailable"); }
      } finally {
        window.clearTimeout(timeout);
      }
    };
    void refresh();
    const timer = window.setInterval(() => { void refresh(); }, 30000);
    window.addEventListener("focus", refresh);
    document.addEventListener("visibilitychange", refresh);
    return () => { active = false; controller?.abort(); window.clearInterval(timer); window.removeEventListener("focus", refresh); document.removeEventListener("visibilitychange", refresh); };
  }, [refreshKey]);
  return { products, error };
}

export default function StockAvailability({ sizes, error = "" }: { sizes?: AvailabilityBySize; error?: string }) {
  if (!sizes) return <p role="status" className="text-xs text-amber-500">{error || "Checking availability..."}</p>;
  const rows = Object.entries(sizes);
  return <div className="min-w-0 space-y-2" aria-label="Stock availability">
    <table className="w-full table-fixed text-left text-xs tabular-nums">
      <thead><tr className="border-b border-gray-600 text-gray-400"><th className="w-12 py-2">Size</th><th>Physical</th><th>Reserved</th><th>Available</th></tr></thead>
      <tbody>{rows.map(([size, stock]) => <tr key={size} className="border-b border-gray-700/40"><th className="py-2">{size}</th><td>{stock.physical}</td><td className="text-amber-500">{stock.reserved}</td><td className="font-bold text-green-500">{stock.available}</td></tr>)}</tbody>
    </table>
    {rows.flatMap(([size, stock]) => stock.orders.map(order => <p key={`${size}:${order.platform}:${order.order_number}`} className="break-words text-xs text-amber-500">{order.platform} · Order {order.order_number} · {size}: {order.allocated_quantity} reserved{order.quantity > order.allocated_quantity ? ` · ${order.quantity - order.allocated_quantity} awaiting production` : ""}</p>))}
  </div>;
}