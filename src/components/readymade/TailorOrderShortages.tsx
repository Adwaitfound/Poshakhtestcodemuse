"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { createUuid } from "@/lib/create-uuid";
import type { OrderShortage, ShortageReport } from "@/lib/tailor-order-shortages";

export default function TailorOrderShortages({ onCreated }: { onCreated: () => void }) {
  const [report, setReport] = useState<ShortageReport | null>(null);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const busy = useRef(false);
  const pendingRequest = useRef<{ key: string; revision: string; requestId: string } | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setReport(null);
    setError("");
    try {
      const response = await fetch("/api/readymade/tailor/order-shortages", {
        credentials: "include", cache: "no-store", signal: AbortSignal.timeout(20000),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "Could not load order shortages");
      setReport(result);
    } catch (problem) {
      setError((problem as Error).message);
    } finally { setLoading(false); }
  }, []);

  useEffect(() => { void load(); }, [load]);

  const approve = async (group: OrderShortage) => {
    if (!report || !report.canApprove || busy.current) return;
    if (!window.confirm(`Create a queued task for ${group.shortage} ${group.product} (${group.size}) pieces? This is pooled online demand, not an order reservation. No stock or fabric will change and production will not start.`)) return;
    busy.current = true;
    setSaving(true);
    setError("");
    setMessage("");
    const previous = pendingRequest.current;
    const requestId = previous?.key === group.key && previous.revision === report.revision ? previous.requestId : createUuid();
    pendingRequest.current = { key: group.key, revision: report.revision, requestId };
    try {
      const response = await fetch("/api/readymade/tailor/order-shortages", {
        method: "POST", credentials: "include", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ requestId, revision: report.revision, key: group.key, quantity: group.shortage }),
        signal: AbortSignal.timeout(20000),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "Could not create the reviewed task");
      pendingRequest.current = null;
      setMessage(`Queued ${result.quantity} pieces. Review the task rate and work type before starting.`);
      onCreated();
      await load();
    } catch (problem) {
      setError((problem as Error).message);
      setReport(null);
    } finally {
      busy.current = false;
      setSaving(false);
    }
  };

  return <section aria-label="Order-based stitching suggestions" className="space-y-3 border-b border-gray-800 pb-5">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <h3 className="text-sm font-bold">Order-based stitching suggestions</h3>
      <button type="button" disabled={loading || saving} onClick={() => void load()} className="rounded-lg border border-gray-700 px-3 py-2 text-xs disabled:opacity-50">Refresh shortages</button>
    </div>
    <p className="text-xs text-gray-400">Imported unfulfilled Shopify and Amazon merchant-fulfilled orders only. Ready stock and queued/live online tasks (including pending QC) are counted once across both channels. Cut-only and independent Production &amp; costing batches are excluded. This list does not reserve stock or start production.</p>
    {loading && <p role="status" className="text-sm text-gray-400">Checking orders, stock and queued work...</p>}
    {error && <p role="alert" className="break-words text-sm text-rose-300">{error}</p>}
    {message && <p role="status" className="text-sm text-green-300">{message}</p>}
    {!loading && report && <>
      <p className="text-xs text-gray-400">{report.eligibleOrders} eligible orders · Checked {new Date(report.checkedAt).toLocaleString("en-IN", { timeZone: "Asia/Kolkata" })} IST. Imported data, not a live Shopify/Amazon fetch.</p>
      {report.issues.length > 0 && <div role="alert" className="space-y-1 rounded-xl border border-amber-900 p-3 text-xs text-amber-200">
        <p className="font-bold">Review required before creating more work. Quantities below are incomplete until these issues are resolved.</p>
        <ul className="max-h-48 list-inside list-disc overflow-y-auto">{report.issues.map((issue, index) => <li key={index} className="break-words">{issue.source}: {issue.message}</li>)}</ul>
      </div>}
      {report.groups.length === 0 && <p className="text-sm text-gray-400">{report.issues.length ? "No fully mapped demand to display." : "No eligible unfulfilled order demand in imported orders."}</p>}
      {report.groups.length > 0 && !report.groups.some(group => group.shortage > 0) && report.canApprove && <p className="text-sm text-green-300">Current mapped demand is covered by ready stock and queued work. No extra stitching is suggested.</p>}
      <div className="max-h-[36rem] space-y-3 overflow-y-auto">
        {report.groups.map(group => <div key={group.key} className="rounded-xl border border-gray-800 p-3">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="min-w-0 flex-1">
              <p className="break-words text-sm font-bold">{group.product} · {group.size}</p>
              <p className="text-xs text-gray-400">Ordered {group.demand} · Ready {group.ready} · Queued / live / QC {group.queued}</p>
              <p className="mt-1 text-sm text-amber-200">Suggested to make: {report.canApprove ? group.shortage : "Review required"}</p>
              <details className="mt-2 text-xs text-gray-400"><summary className="cursor-pointer">Source orders ({group.orders.length})</summary>
                <ul className="mt-1 space-y-1">{group.orders.map(order => <li key={order.id} className="break-words">{order.platform} · {order.number || order.id} · {order.quantity} pcs</li>)}</ul>
              </details>
            </div>
            <button type="button" disabled={!report.canApprove || group.shortage <= 0 || saving}
              onClick={() => void approve(group)} className="rounded-lg bg-[#cdfc4c] px-3 py-2 text-xs font-bold text-black disabled:opacity-40">Approve &amp; create task</button>
          </div>
        </div>)}
      </div>
    </>}
  </section>;
}
