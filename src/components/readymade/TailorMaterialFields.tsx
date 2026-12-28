"use client";

import { useEffect, useState } from "react";

export type MaterialInput = { actualFabricUsed: string; productionBatchId: string };
export type FloorCatalogItem = {
  id: string; name: string; type: string; imageUrl?: string | null;
  parentFabricId?: string | null; lengthRequiredPerOutfit?: number | null;
  costPerMeter?: number | null; actualCostPerMeter?: number | null;
  stitchingCost?: number | null; currentLength?: number | null;
  stockBreakdown?: Record<string, number> | null;
};
type CuttingBatch = {
  id: string; outfit_id: string; platform: string; order_number: string;
  sizes: Record<string, number>; received_sizes: Record<string, number>;
  fabric_used: number; fabric_rate: number; cutting_rate: number;
};

export function useTailorCatalog(items: unknown[]) {
  const [catalog, setCatalog] = useState<unknown[]>([]);
  useEffect(() => {
    if (items.length) return;
    const controller = new AbortController();
    fetch("/api/readymade/tailor/inventory", { credentials: "include", cache: "no-store", signal: controller.signal })
      .then(async (response) => {
        if (!response.ok) return;
        const result = await response.json();
        if (!controller.signal.aborted && Array.isArray(result.catalog)) setCatalog(result.catalog);
      }).catch(() => {});
    return () => controller.abort();
  }, [items.length]);
  return items.length ? items : catalog;
}

export default function TailorMaterialFields({ product, productId, workType, platform, orderNumber, quantity, rate, value, onChange }: {
  product: string; productId?: string; workType: string; platform: string; orderNumber: string;
  quantity: number; rate: number; value: MaterialInput; onChange: (value: MaterialInput) => void;
}) {
  const [catalog, setCatalog] = useState<FloorCatalogItem[]>([]);
  const [batches, setBatches] = useState<CuttingBatch[]>([]);
  const [error, setError] = useState("");
  useEffect(() => {
    let active = true;
    fetch("/api/readymade/tailor/inventory", { credentials: "include", cache: "no-store" })
      .then(async (response) => {
        const result = await response.json();
        if (!response.ok) throw new Error(result.error || "Could not load fabric recipes");
        if (active) {
          setCatalog(result.catalog || []);
          setBatches(result.batches || []);
          setError(result.workflowReady ? "" : "Inventory migration pending");
        }
      }).catch((reason) => { if (active) setError(reason.message); });
    return () => { active = false; };
  }, [product, workType]);
  const outfit = catalog.find((item) => item.id === productId) || catalog.find((item) => item.type === "outfit" && item.name.trim().toLowerCase() === product.trim().toLowerCase());
  const fabric = catalog.find((item) => item.id === outfit?.parentFabricId);
  const matching = batches.filter((batch) => batch.outfit_id === outfit?.id && batch.platform === platform && batch.order_number === orderNumber.trim() && Object.entries(batch.sizes).some(([size, count]) => Number(count) > Number(batch.received_sizes[size] || 0)));
  const batch = matching.find((item) => item.id === value.productionBatchId);
  const expected = Number(outfit?.lengthRequiredPerOutfit || 0) * quantity;
  const metres = value.actualFabricUsed ? Number(value.actualFabricUsed) : expected;
  const fabricRate = Number(fabric?.actualCostPerMeter || fabric?.costPerMeter || 0);
  const fabricCost = workType === "Stitch" && batch ? Number(batch.fabric_used) * Number(batch.fabric_rate) / Object.values(batch.sizes).reduce((sum, count) => sum + Number(count), 0) : quantity > 0 ? metres * fabricRate / quantity : 0;
  const labour = rate + (workType === "Stitch" ? Number(batch?.cutting_rate || 0) : 0);
  return <div className="space-y-3 border-t border-gray-800 pt-3 text-sm normal-case text-white">
    {error && <p role="status" className="text-amber-300">{error}</p>}
    {workType === "Stitch" ? <label className="block space-y-1 text-xs text-gray-400">Cutting batch
      <select required value={value.productionBatchId} onChange={(event) => onChange({ ...value, productionBatchId: event.target.value })} className="w-full rounded-lg border border-gray-800 bg-black p-3 text-sm text-white">
        <option value="">Select cutting batch</option>
        {matching.map((item) => <option key={item.id} value={item.id}>{item.id.slice(0, 8)} · {item.order_number || "Stock batch"} · {Object.entries(item.sizes).map(([size, count]) => `${size}: ${Number(count) - Number(item.received_sizes[size] || 0)}`).join(", ")}</option>)}
      </select>
    </label> : <div className="grid gap-3 sm:grid-cols-2">
      <div><p className="text-xs text-gray-400">Fabric</p><p className="break-words">{fabric?.name || "Recipe not configured"}</p><p className="text-xs text-gray-400">{Number(outfit?.lengthRequiredPerOutfit || 0)} m/outfit · {expected.toFixed(2)} m planned</p></div>
      <label className="block space-y-1 text-xs text-gray-400">Fabric used (m)
        <input type="number" min="0.001" step="0.001" value={value.actualFabricUsed} placeholder={expected ? expected.toFixed(3) : "Metres"} onChange={(event) => onChange({ ...value, actualFabricUsed: event.target.value })} className="w-full rounded-lg border border-gray-800 bg-black p-3 text-sm text-white" />
      </label>
    </div>}
    <div className="flex flex-wrap justify-between gap-2 text-xs text-gray-400"><span>Fabric ₹{fabricCost.toFixed(2)}/piece</span><span>Tailoring ₹{labour.toFixed(2)}/piece</span><strong className="text-[#cdfc4c]">Cost ₹{(fabricCost + labour).toFixed(2)}/piece</strong></div>
  </div>;
}