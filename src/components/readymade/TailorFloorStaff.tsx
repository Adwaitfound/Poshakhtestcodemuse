"use client";

import React, { useCallback, useEffect, useMemo, useState } from "react";
import StylePicker from "./StylePicker";
import QCSubmissionDialog from "./QCSubmissionDialog";
import QCPhotoCapture from "./QCPhotoCapture";
import { useTailorCatalog } from "./TailorMaterialFields";
import TailorProductionCosting from "./TailorProductionCosting";
import { useTailorProductImages, resolveTailorProductImage } from "@/lib/tailor-product-images";
import { liveSubmissionId } from "@/lib/tailor-submission";
import { elapsedProductionTime, firstProductionStart } from "@/lib/tailor-live";
import { createUuid } from "@/lib/create-uuid";
import { cleanTailorProductName, findTailorProduct, tailorProductKey } from "@/lib/tailor-product";
import { createReadPollingPolicy } from "@/lib/read-polling";
import { startTaskWork } from "@/lib/tailor-live-start";
import { notifyTailorFloorChanged, subscribeTailorFloorChanges } from "@/lib/tailor-floor-sync";
import {
  Activity,
  Image as ImageIcon,
  ListTodo,
  RefreshCw,
  Shirt,
  User,
} from "lucide-react";

type WorkerDoc = {
  id: string;
  status?: string;
  quantity?: string | number;
  product?: string;
  productId?: string;
  product_id?: string;
  productionBatchId?: string;
  liveStartRequestId?: string;
  costingBatchId?: string;
  legacyStart?: boolean;
  product_name?: string;
  orderNumber?: string;
  order_number?: string;
  platform?: string;
  size?: string;
  workType?: string;
  priority?: string | number;
  assignee?: string;
  pieceRate?: string | number;
  startedBy?: string;
  startedAt?: string;
  tailors?: string[];
  products?: { id?: string; name: string; image?: string | null }[];
  [field: string]: unknown;
};
type WorkType = "Both" | "Cut" | "Stitch";
type Photos = { chest: string; waist: string; hip: string };
type InventoryRecord = {
  id?: unknown;
  type?: unknown;
  name?: unknown;
  imageUrl?: unknown;
  image?: unknown;
};
type Props = {
  inventoryItems?: unknown[];
  userProfile?: { name?: string; role?: string };
  onPendingSaveChange?: (pending: boolean) => void;
  initialTab?: "tasks" | "live" | "add-batch" | "production";
  embedded?: boolean;
};

const sizes = ["XXS", "XS", "S", "M", "L", "XL", "XXL", "Custom size"];
const channels = ["Shopify / Website", "Amazon", "Myntra", "BR", "FC"];
const emptyPhotos = (): Photos => ({ chest: "", waist: "", hip: "" });

function channelTone(channel: string) {
  const normalized = channel.toLowerCase();
  if (normalized.includes("amazon"))
    return { border: "border-orange-900/60", title: "text-orange-300" };
  if (normalized.includes("myntra"))
    return { border: "border-rose-900/60", title: "text-rose-300" };
  return { border: "border-emerald-900/60", title: "text-emerald-300" };
}

async function request(
  method: "GET" | "POST" | "PATCH",
  body?: Record<string, unknown>,
  query = "",
) {
  const params = new URLSearchParams(query);
  if (method === "GET" && params.get("collection") === "priority_tasks" && !params.has("documentId")) params.set("active", "true");
  const response = await fetch(`/api/readymade/tailor/floor-data?${params}`, {
    method,
    credentials: "include",
    headers: body ? { "Content-Type": "application/json" } : undefined,
    body: body ? JSON.stringify(body) : undefined,
    cache: "no-store",
    signal: method === "GET" ? AbortSignal.timeout(15000) : undefined,
  });
  const result = await response.json().catch(() => ({}));
  if (!response.ok)
    throw new Error(result.error || "Tailor Floor request failed");
  if (method !== "GET") notifyTailorFloorChanged();
  return result;
}

function today() {
  return new Date().toISOString().slice(0, 10);
}

function productName(value?: string) {
  return cleanTailorProductName(value);
}

function isInventoryRecord(value: unknown): value is InventoryRecord {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function documentData(document: WorkerDoc): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(document).filter(
      ([field]) => !["id", "pieceId", "subId"].includes(field),
    ),
  );
}

function isActiveTask(item: WorkerDoc) {
  return (
    !item.costingBatchId &&
    typeof item.status === "string" &&
    ["pending", "rejected", "in_progress"].includes(item.status) &&
    Number(item.quantity) > 0
  );
}

function photoData(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error("Could not read photo"));
    reader.onload = () => {
      const image = new Image();
      image.onerror = () => reject(new Error("Could not process photo"));
      image.onload = () => {
        const scale = Math.min(1, 800 / image.width);
        const canvas = document.createElement("canvas");
        canvas.width = Math.round(image.width * scale);
        canvas.height = Math.round(image.height * scale);
        const context = canvas.getContext("2d");
        if (!context)
          return reject(new Error("Photo processing is unavailable"));
        context.drawImage(image, 0, 0, canvas.width, canvas.height);
        resolve(canvas.toDataURL("image/jpeg", 0.65));
      };
      image.src = String(reader.result);
    };
    reader.readAsDataURL(file);
  });
}

function PhotosInput({
  value,
  onChange,
  workType,
  cameraOnly = false,
}: {
  value: Photos;
  onChange: (slot: keyof Photos, data: string) => void;
  workType: WorkType;
  cameraOnly?: boolean;
}) {
  const slots: (keyof Photos)[] =
    workType === "Cut" ? ["chest"] : ["chest", "waist", "hip"];
  return (
    <div className="grid gap-3 sm:grid-cols-3">
      {slots.map((slot) => (
        <div key={slot}>
          <p className="mb-1 text-center text-[10px] font-bold uppercase text-gray-500">
            {workType === "Cut" ? "Fabric proof" : slot}
          </p>
          {value[slot] ? (
            <div className="relative h-24 overflow-hidden rounded-lg border border-[#cdfc4c]">
              <img
                src={value[slot]}
                alt={`${slot} photo`}
                className="h-full w-full object-cover"
              />
              <button
                type="button"
                onClick={() => onChange(slot, "")}
                className="absolute right-1 top-1 rounded-full bg-rose-600 px-2 py-1 text-xs"
              >
                Remove
              </button>
            </div>
          ) : cameraOnly ? (
            <QCPhotoCapture label={workType === "Cut" ? "fabric proof" : slot} onCapture={photo => onChange(slot, photo)} />
          ) : (
            <div className="grid grid-cols-2 items-start gap-2">
              <label
                title="Choose photo"
                className="relative grid h-28 cursor-pointer place-items-center rounded-lg border border-dashed border-gray-700 bg-black text-gray-400"
              >
                <ImageIcon size={18} />
                <input
                  type="file"
                  accept="image/*"
                  className="absolute inset-0 opacity-0"
                  onChange={async (event) => {
                    const input = event.currentTarget;
                    const file = input.files?.[0];
                    if (file) onChange(slot, await photoData(file));
                    input.value = "";
                  }}
                />
              </label>
              <QCPhotoCapture label={workType === "Cut" ? "fabric proof" : slot} onCapture={photo => onChange(slot, photo)} />
            </div>
          )}
        </div>
      ))}
    </div>
  );
}

function StaffProductPreview({
  product,
}: {
  product?: { name: string; image?: string };
}) {
  if (!product) return null;
  return (
    <div className="flex min-w-0 items-center gap-3 rounded-xl border border-gray-800 bg-[#111] p-3">
      <div className="grid h-16 w-16 shrink-0 place-items-center overflow-hidden rounded-lg bg-black">
        {product.image ? (
          <img
            src={product.image}
            alt={product.name}
            className="h-full w-full object-cover"
          />
        ) : (
          <ImageIcon className="text-gray-600" size={24} />
        )}
      </div>
      <div className="min-w-0">
        <p className="text-[10px] font-bold uppercase tracking-widest text-gray-500">
          Style in this batch
        </p>
        <p className="break-words font-bold text-white">{product.name}</p>
      </div>
    </div>
  );
}

export default function TailorFloorStaff({
  inventoryItems = [],
  userProfile,
  onPendingSaveChange,
  initialTab = "tasks",
  embedded = false,
}: Props) {
  const [tab, setTab] = useState<"tasks" | "live" | "add-batch" | "production">(initialTab);
  const imageMetadata = useTailorProductImages();
  const [costingPending, setCostingPending] = useState(false);
  const handleCostingPending = useCallback((pending: boolean) => {
    setCostingPending(pending);
    onPendingSaveChange?.(pending);
  }, [onPendingSaveChange]);
  const [liveClock, setLiveClock] = useState(Date.now);
  const [liveOrder, setLiveOrder] = useState<string[]>([]);
  const [tasks, setTasks] = useState<WorkerDoc[]>([]);
  const [tailors, setTailors] = useState(["Sajid", "Rustom"]);
  const [products, setProducts] = useState<{ name: string; image?: string }[]>(
    [],
  );
  const [tailor, setTailor] = useState("");
  const [loading, setLoading] = useState(true);
  const [refreshTick, setRefreshTick] = useState(0);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [search, setSearch] = useState("");
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [qcOpen, setQcOpen] = useState(false);
  const [photos, setPhotos] = useState<Photos>(emptyPhotos);
  const [batchPhotos, setBatchPhotos] = useState<Photos>(emptyPhotos);
  const [batch, setBatch] = useState({
    date: today(),
    product: "",
    platform: channels[0],
    orderNumber: "",
    workType: "Both" as WorkType,
    pieceRate: 250,
    sizes: Object.fromEntries(sizes.map((size) => [size, 0])) as Record<
      string,
      number
    >,
  });

  const inventoryCatalog = useTailorCatalog(inventoryItems);
  const inventoryProducts = useMemo(
    () =>
      inventoryCatalog.flatMap((item) => {
        if (!isInventoryRecord(item) || item.type !== "outfit") return [];
        return [
          {
            id: typeof item.id === "string" ? item.id : undefined,
            name: productName(typeof item.name === "string" ? item.name : ""),
            image:
              resolveTailorProductImage(imageMetadata, { productId: typeof item.id === "string" ? item.id : undefined }) ||
              (typeof item.imageUrl === "string"
                ? item.imageUrl
                : typeof item.image === "string"
                  ? item.image
                  : undefined),
          },
        ];
      }),
    [inventoryCatalog, imageMetadata.images, imageMetadata.variantImages],
  );
  const productCatalog = [
    ...products.map((product) => {
      const inventory = findTailorProduct(inventoryProducts, { name: product.name });
      return { ...product, id: inventory?.id, image: inventory?.image || product.image };
    }),
    ...inventoryProducts.filter((item) => !products.some((product) => tailorProductKey(product.name) === tailorProductKey(item.name))),
  ];
  const selectedBatchProduct = productCatalog.find(
    (item) => item.name === batch.product,
  );
  const getProductImage = (product: string, productId?: string | null) =>
    resolveTailorProductImage(imageMetadata, { productId, setupImageUrl: findTailorProduct(productCatalog, { id: productId, name: product })?.image })
      || (productId ? `/api/readymade/tailor/inventory/image?productId=${encodeURIComponent(productId)}` : undefined)
  const name = userProfile?.name || "Tailor";
  const [batchSubmissionId, setBatchSubmissionId] = useState(() => createUuid());

  useEffect(() => subscribeTailorFloorChanges(() => {
    setRefreshTick(value => value + 1);
  }), []);

  useEffect(() => {
    let mounted = true;
    const polling = createReadPollingPolicy();
    const loadSetup = async () => {
      if (!polling.start(document.visibilityState === "visible")) return;
      try {
        const [taskResponse, configResponse] = await Promise.all([
          request("GET", undefined, "?collection=priority_tasks"),
          request("GET", undefined, "?collection=config"),
        ]);
        if (!mounted) return;
        const taskDocs = taskResponse.documents?.priority_tasks || [];
        setTasks(taskDocs.filter(isActiveTask));
        const priorityOrder = (configResponse.documents?.config || []).find((item: WorkerDoc) => item.id === "live-priority")?.order;
        setLiveOrder(Array.isArray(priorityOrder) ? priorityOrder.filter((id: unknown): id is string => typeof id === "string") : []);
        const config = (configResponse.documents?.config || []).find(
          (item: WorkerDoc) => item.id === "setup",
        );
        const configuredNames = Array.isArray(config?.tailors)
          ? config.tailors.filter(
              (item: unknown): item is string => typeof item === "string",
            )
          : [];
        const names = configuredNames.length
          ? configuredNames
          : ["Sajid", "Rustom"];
        setTailors(names);
        setProducts(Array.isArray(config?.products) ? config.products : []);
        setTailor((current) =>
          names.includes(current) ? current : names[0] || "",
        );
        setError("");
        polling.success();
      } catch (reason) {
        polling.failure();
        if (mounted) setError((reason as Error).message);
      } finally {
        if (mounted) setLoading(false);
      }
    };
    void loadSetup();
    const timer = window.setInterval(loadSetup, 60000);
    const resume = () => {
      if (document.visibilityState === "visible") setRefreshTick(value => value + 1);
    };
    window.addEventListener("focus", resume);
    window.addEventListener("online", resume);
    document.addEventListener("visibilitychange", resume);
    return () => {
      mounted = false;
      window.clearInterval(timer);
      window.removeEventListener("focus", resume);
      window.removeEventListener("online", resume);
      document.removeEventListener("visibilitychange", resume);
    };
  }, [refreshTick]);

  useEffect(() => {
    if (!notice) return;
    const timer = window.setTimeout(() => setNotice(""), 3500);
    return () => window.clearTimeout(timer);
  }, [notice]);

  const activeTasks = tasks.filter(
    (task) =>
      typeof task.status === "string" &&
      ["pending", "rejected"].includes(task.status) &&
      `${task.product || task.product_name || ""} ${task.orderNumber || ""}`
        .toLowerCase()
        .includes(search.toLowerCase()),
  );
  const liveTasks = tasks.filter((task) => task.status === "in_progress").sort((left, right) => {
    const leftRank = liveOrder.indexOf(left.id);
    const rightRank = liveOrder.indexOf(right.id);
    if (leftRank >= 0 || rightRank >= 0) return (leftRank < 0 ? Infinity : leftRank) - (rightRank < 0 ? Infinity : rightRank);
    return Number(left.priority || 3) - Number(right.priority || 3) || left.id.localeCompare(right.id);
  });
  const piecesFor = (task: WorkerDoc) =>
    Array.from(
      { length: Math.max(0, Number(task.quantity) || 0) },
      (_, index) => ({ ...task, pieceId: `${task.id}-${index}` }),
    );
  const selectedLivePieces = liveTasks.flatMap(piecesFor).filter(piece => selected.has(piece.pieceId));
  const openLiveQc = () => {
    setError("");
    setNotice("");
    setQcOpen(true);
  };
  const updatePhotos =
    (target: "live" | "batch") => (slot: keyof Photos, value: string) => {
      const setter = target === "live" ? setPhotos : setBatchPhotos;
      setter((current) => ({ ...current, [slot]: value }));
    };

  const postTask = async (task: Record<string, unknown>) =>
    request("POST", { collection: "priority_tasks", data: task });
  const patchTask = async (id: string, updates: Record<string, unknown>) =>
    request("PATCH", { collection: "priority_tasks", documentId: id, updates });
  const postLedger = async (entry: Record<string, unknown>, documentId?: string) =>
    request("POST", { collection: "ledger", data: entry, documentId });

  const toggle = (id: string) =>
    setSelected((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  useEffect(() => {
    if (tab !== "live") return;
    setLiveClock(Date.now());
    const timer = window.setInterval(() => setLiveClock(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [tab]);

  const startWork = async () => {
    const chosen = tasks
      .flatMap(piecesFor)
      .filter(
        (piece) =>
          selected.has(piece.pieceId) && piece.status !== "in_progress",
      );
    if (!chosen.length) return setNotice("Select pieces to start.");
    try {
      if (chosen.some(piece => piece.assignee && piece.assignee !== "Any" && piece.assignee !== name)) throw new Error("Some selected work is assigned to another tailor.");
      if (!window.confirm("Start selected tasks? No fabric is deducted. Finished stock is recorded only after QC approval.")) return;
      const counts = chosen.reduce<Record<string, number>>((all, piece) => ({ ...all, [piece.id]: (all[piece.id] || 0) + 1 }), {});
      setSaving(true);
      try {
        await startTaskWork(createUuid(), name, Object.entries(counts).map(([taskId, quantity]) => ({ taskId, quantity })));
        notifyTailorFloorChanged();
        setSelected(new Set());
        setTab("live");
        setNotice("Selected work started. No fabric deducted.");
        const response = await request("GET", undefined, "?collection=priority_tasks");
        setTasks((response.documents?.priority_tasks || []).filter(isActiveTask));
      } finally { setSaving(false); }
    } catch (reason) {
      setNotice((reason as Error).message);
    }
  };

  const returnPiece = async (task: WorkerDoc, pieceId: string) => {
    if (task.liveStartRequestId) return setNotice("Fabric has already been issued. Submit for QC or ask an administrator to reconcile the material first.");
    if (!window.confirm("Return this piece to the task queue?")) return;
    setSaving(true);
    try {
      const quantity = Number(task.quantity) || 1;
      if (quantity <= 1)
        await patchTask(task.id, {
          status: "pending",
          startedBy: null,
          startedAt: null,
        });
      else {
        await patchTask(task.id, { quantity: quantity - 1 });
        await postTask({
          ...documentData(task),
          quantity: 1,
          status: "pending",
          startedBy: null,
          startedAt: null,
        });
      }
      setSelected((current) => {
        const next = new Set(current);
        next.delete(pieceId);
        return next;
      });
      const response = await request(
        "GET",
        undefined,
        "?collection=priority_tasks",
      );
      setTasks((response.documents?.priority_tasks || []).filter(isActiveTask));
    } catch (reason) {
      setNotice((reason as Error).message);
    } finally {
      setSaving(false);
    }
  };

  const submitLive = async () => {
    const chosen = liveTasks
      .flatMap(piecesFor)
      .filter((piece) => selected.has(piece.pieceId));
    if (!chosen.length) return setNotice("Select completed pieces.");
    const fullQc = chosen.some((piece) => piece.workType !== "Cut");
    if (!photos.chest || (fullQc && (!photos.waist || !photos.hip)))
      return setNotice(
        fullQc ? "Add all three QC photos." : "Add a fabric proof photo.",
      );
    setSaving(true);
    try {
      const groups = chosen.reduce<Record<string, WorkerDoc[]>>(
        (result, piece) => {
          const key = JSON.stringify([piece.productId ?? piece.product_id ?? "", piece.product ?? piece.product_name ?? "", piece.orderNumber ?? piece.order_number ?? "", piece.startedBy || tailor, piece.workType || "Both", piece.platform || channels[0], piece.productionBatchId || "", piece.liveStartRequestId || "", Number(piece.pieceRate ?? (piece.workType === "Both" ? 250 : 120))]);
          result[key] ||= [];
          result[key].push(piece);
          return result;
        },
        {},
      );
      for (const [key, group] of Object.entries(groups)) {
        const [, product, orderNumber, tailorName, workType] = JSON.parse(key) as string[];
        const first = group[0];
        const sizeBreakdown = group.reduce<Record<string, number>>(
          (result, piece) => {
            if (piece.size) result[piece.size] = (result[piece.size] || 0) + 1;
            return result;
          },
          {},
        );
        const rate = Number(
          first.pieceRate ?? (workType === "Both" ? 250 : 120),
        );
        await postLedger({
          liveStartedAt: firstProductionStart(group),
          liveSubmittedAt: new Date().toISOString(),
          livePieceStarts: group.map(piece => ({ taskId: piece.id, size: piece.size, startedAt: piece.startedAt || null })),
          productId: first.productId ?? first.product_id,
          productionBatchId: first.productionBatchId,
          liveStartRequestId: first.liveStartRequestId,
          sourceTasks: Array.from(new Set(group.map((piece) => piece.id))).map((taskId) => ({ taskId, quantity: group.filter((piece) => piece.id === taskId).length })),
          date: today(),
          tailor: tailorName,
          product,
          platform: first.platform || channels[0],
          orderNumber,
          sizes: sizeBreakdown,
          pieceRate: rate,
          workType,
          type: "production",
          totalPieces: group.length,
          amount: group.length * rate,
          imageUrls: photos,
          qcStatus: "pending",
          timestamp: new Date().toISOString(),
        }, await liveSubmissionId(group));
      }
      setSelected(new Set());
      setPhotos(emptyPhotos());
      setQcOpen(false);
      setNotice("Production submitted for QC.");
      const response = await request(
        "GET",
        undefined,
        "?collection=priority_tasks",
      );
      setTasks((response.documents?.priority_tasks || []).filter(isActiveTask));
    } catch (reason) {
      setNotice((reason as Error).message);
    } finally {
      setSaving(false);
    }
  };

  const submitBatch = async (event: React.FormEvent) => {
    event.preventDefault();
    const breakdown = Object.fromEntries(
      Object.entries(batch.sizes).filter(([, count]) => count > 0),
    );
    const total = Object.values(breakdown).reduce(
      (sum, count) => sum + Number(count),
      0,
    );
    if (!batch.product || !total)
      return setNotice("Choose a style and enter at least one piece.");
    const fullQc = batch.workType !== "Cut";
    if (
      !batchPhotos.chest ||
      (fullQc && (!batchPhotos.waist || !batchPhotos.hip))
    )
      return setNotice(
        fullQc ? "Add all three QC photos." : "Add a fabric proof photo.",
      );
    setSaving(true);
    try {
      const product = productName(batch.product);
      await postLedger({
        productId: selectedBatchProduct?.id,
        date: batch.date,
        tailor,
        product,
        platform: batch.platform,
        orderNumber: batch.orderNumber,
        sizes: breakdown,
        pieceRate: batch.pieceRate,
        workType: batch.workType,
        type: "production",
        totalPieces: total,
        amount: total * batch.pieceRate,
        imageUrls: batchPhotos,
        qcStatus: "pending",
        timestamp: new Date().toISOString(),
      }, batchSubmissionId);
      setBatch((current) => ({
        ...current,
        date: today(),
        product: "",
        orderNumber: "",
        sizes: Object.fromEntries(sizes.map((size) => [size, 0])),
      }));
      setBatchPhotos(emptyPhotos());
      setBatchSubmissionId(createUuid());
      setNotice("Batch submitted for QC.");
    } catch (reason) {
      setNotice((reason as Error).message);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="-mx-4 -mt-4 min-h-[calc(100vh-5rem)] bg-[#0a0a0a] px-4 pb-28 pt-5 text-white sm:-mx-6 sm:px-6">
      <div className="mx-auto max-w-7xl space-y-5">
        {!embedded && <><header className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h1 className="text-2xl font-black sm:text-3xl">Poshakh Sync</h1>
            <p className="mt-1 text-sm text-gray-400">
              Factory production floor
            </p>
          </div>
          <div className="flex items-center gap-2">
            <select
              value={tailor}
              onChange={(event) => setTailor(event.target.value)}
              aria-label="Action as tailor"
              className="rounded-xl border border-gray-800 bg-[#111] px-3 py-2 text-xs font-bold"
            >
              {tailors.map((item) => (
                <option key={item}>{item}</option>
              ))}
            </select>
            <span className="flex items-center gap-2 rounded-xl border border-gray-800 bg-[#111] px-3 py-2 text-xs font-bold">
              <User size={15} className="text-[#cdfc4c]" />
              {name}
            </span>
          </div>
        </header>
        <nav aria-label="Tailor Floor" className="border-y border-gray-800 bg-black/95 px-1 print:hidden">
          <div className="flex max-w-xl">
            {(
              [
                ["tasks", ListTodo],
                ["live", Activity],
                ["add-batch", Shirt],
                ["production", Shirt],
              ] as const
            ).map(([id, Icon]) => (
              <button
                key={id}
                disabled={costingPending}
                onClick={() => {
                  setSelected(new Set());
                  setTab(id);
                }}
                className={`flex flex-1 flex-col items-center gap-1 py-3 text-[10px] font-black uppercase ${tab === id ? "text-[#cdfc4c]" : "text-gray-500"}`}
              >
                <Icon size={20} />
                {id === "add-batch" ? "Add Batch" : id}
              </button>
            ))}
          </div>
        </nav></>}
        {tab === "production" && <TailorProductionCosting canManage={false} tailors={tailors} onPendingSaveChange={handleCostingPending} onChanged={() => {
          void request("GET", undefined, "?collection=priority_tasks").then(result => setTasks((result.documents?.priority_tasks || []).filter(isActiveTask))).catch(failure => setError(failure instanceof Error ? failure.message : "Could not refresh task progress."));
        }} />}
        {(imageMetadata.error || imageMetadata.warnings.length > 0) && <div role="status" className="text-sm text-amber-200">{imageMetadata.error || `${imageMetadata.warnings.length} image-mapping notices; inventory/Setup fallback is in use.`}<button type="button" onClick={() => void imageMetadata.refresh()} className="ml-2 rounded border border-amber-800 px-2 py-1">Refresh product images</button>{imageMetadata.warnings.length > 0 && <details><summary>Show image-mapping details</summary><ul className="max-h-48 overflow-y-auto">{imageMetadata.warnings.map((warning, index) => <li key={index}>{warning}</li>)}</ul></details>}</div>}
        {error && (
          <div className="rounded-xl border border-rose-700/50 bg-rose-950/30 p-3 text-sm text-rose-200">
            {error}
          </div>
        )}
        {notice && (
          <div className="rounded-xl border border-[#cdfc4c]/30 bg-[#cdfc4c]/10 p-3 text-sm text-[#cdfc4c]">
            {notice}
          </div>
        )}
        {!loading && tab === "add-batch" && selectedBatchProduct && (
          <StaffProductPreview product={selectedBatchProduct} />
        )}
        {loading ? (
          <div className="rounded-2xl border border-gray-800 bg-[#111] p-12 text-center text-gray-400">
            <RefreshCw className="mx-auto mb-3 animate-spin text-[#cdfc4c]" />
            Loading assignments...
          </div>
        ) : tab === "tasks" ? (
          <section className="space-y-4">
            <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
              <div>
                <h2 className="flex items-center gap-2 text-2xl font-black">
                  <ListTodo className="text-rose-400" />
                  Priority Tasks
                </h2>
                <p className="text-sm text-gray-400">
                  Select pieces to start working.
                </p>
              </div>
              <input
                value={search}
                onChange={(event) => setSearch(event.target.value)}
                placeholder="Search styles or order #"
                className="rounded-xl border border-gray-800 bg-[#111] px-3 py-2.5 text-sm sm:w-64"
              />
            </div>
            {channels.map((channel) => {
              const channelTasks = activeTasks.filter(
                (task) => (task.platform || channels[0]) === channel,
              );
              if (!channelTasks.length) return null;
              const tone = channelTone(channel);
              return (
                <section
                  key={channel}
                  className={`rounded-2xl border ${tone.border} bg-[#111] p-4`}
                >
                  <h3 className={`mb-3 font-black ${tone.title}`}>
                    {channel}{" "}
                    <span className="ml-2 text-xs text-gray-500">
                      {channelTasks.reduce(
                        (sum, item) => sum + Number(item.quantity || 0),
                        0,
                      )}{" "}
                      pieces
                    </span>
                  </h3>
                  <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
                    {channelTasks.map((task) => (
                      <article
                        key={task.id}
                        className="rounded-xl border border-gray-800 bg-black p-3"
                      >
                        <div className="flex items-start justify-between gap-3">
                          <div>
                            <p className="font-bold">
                              {productName(task.product || task.product_name)}
                            </p>
                            <p className="mt-1 text-xs text-gray-400">
                              {task.size} · {task.workType || "Both"} ·{" "}
                              {task.orderNumber || "No order #"}
                            </p>
                          </div>
                          <span
                            className={`rounded-md px-2 py-1 text-[10px] font-black ${String(task.priority) === "1" ? "bg-rose-500 text-white" : "bg-gray-800 text-gray-300"}`}
                          >
                            P{task.priority || 3}
                          </span>
                        </div>
                        <div className="mt-3 flex flex-wrap gap-2">
                          {piecesFor(task).map((piece) => (
                            <button
                              key={piece.pieceId}
                              onClick={() => toggle(piece.pieceId)}
                              className={`rounded-lg border px-3 py-2 text-xs font-bold ${selected.has(piece.pieceId) ? "border-[#cdfc4c] bg-[#cdfc4c] text-black" : "border-gray-700 text-gray-300"}`}
                            >
                              {piece.size}{" "}
                              {selected.has(piece.pieceId) ? "✓" : "Select"}
                            </button>
                          ))}
                        </div>
                      </article>
                    ))}
                  </div>
                </section>
              );
            })}
            {!activeTasks.length && (
              <div className="rounded-2xl border border-gray-800 bg-[#111] p-12 text-center text-gray-400">
                Queue is empty.
              </div>
            )}
            <button
              disabled={!selected.size || saving}
              onClick={() => void startWork()}
              className="w-full rounded-xl bg-purple-500 py-3 font-black text-white disabled:opacity-50"
            >
              {saving
                ? "Starting..."
                : `Start selected work (${selected.size})`}
            </button>
          </section>
        ) : tab === "live" ? (
          <section className="space-y-4">
            <div>
              <h2 className="flex items-center gap-2 text-2xl font-black">
                <Activity className="text-purple-400" />
                Live Floor
              </h2>
              <p className="text-sm text-gray-400">
                Choose finished pieces and submit them for QC.
              </p>
            </div>
            {liveTasks.length ? (
              <div className="space-y-3">
                {liveTasks.map((task, taskIndex) => (
                  <article
                    key={task.id}
                    className="rounded-xl border border-gray-800 bg-[#111] p-4"
                  >
                    <div className="flex items-start justify-between gap-3">
                      <span data-live-sequence={taskIndex + 1} className="grid h-12 min-w-12 shrink-0 place-items-center rounded-lg bg-[#cdfc4c] px-2 font-mono text-xl font-black tabular-nums text-black">{taskIndex + 1}</span>
                      <div>
                        <p className="font-black">
                          {productName(task.product || task.product_name)}
                        </p>
                        <p className="mt-1 text-xs text-gray-400">
                          {task.startedBy || tailor} ·{" "}
                          {task.platform || channels[0]} ·{" "}
                          {task.orderNumber || "No order #"}
                        </p>
                        <p className="mt-2 font-mono text-sm text-[#cdfc4c]" title={task.startedAt ? `Started ${new Date(task.startedAt).toLocaleString()}` : "Start time not recorded"}>{elapsedProductionTime(task.startedAt, liveClock)}</p>
                      </div>
                      <span className="rounded-md bg-purple-900/40 px-2 py-1 text-xs font-bold">
                        {task.workType || "Both"}
                      </span>
                    </div>
                    <div className="mt-3 flex flex-wrap gap-2">
                      {piecesFor(task).map((piece) => (
                        <div
                          key={piece.pieceId}
                          className={`flex items-center gap-1 rounded-lg border ${selected.has(piece.pieceId) ? "border-[#cdfc4c]" : "border-gray-800"}`}
                        >
                          <button
                            onClick={() => { toggle(piece.pieceId); openLiveQc(); }}
                            className="px-3 py-2 text-xs font-bold"
                          >
                            {piece.size}{" "}
                            {selected.has(piece.pieceId) ? "✓" : "Select"}
                          </button>
                          {!task.liveStartRequestId && <button
                            onClick={() =>
                              void returnPiece(task, piece.pieceId)
                            }
                            className="border-l border-gray-800 px-2 py-2 text-[10px] text-gray-500"
                          >
                            Return
                          </button>}
                        </div>
                      ))}
                    </div>
                  </article>
                ))}
              </div>
            ) : (
              <div className="rounded-2xl border border-gray-800 bg-[#111] p-12 text-center text-gray-400">
                No active pieces. Start work from Tasks.
              </div>
            )}
            {selectedLivePieces.length > 0 && (
              <>
                <button disabled={saving} onClick={openLiveQc} className="w-full rounded-lg border border-[#cdfc4c]/40 bg-[#cdfc4c]/10 py-3 font-bold text-[#cdfc4c]">Review {selectedLivePieces.length} {selectedLivePieces.length === 1 ? "piece" : "pieces"} for QC</button>
                <QCSubmissionDialog open={qcOpen} busy={saving} onClose={() => setQcOpen(false)} message={error || notice} onToggle={toggle}
                  pieces={liveTasks.flatMap(piecesFor).map(piece => ({ id: piece.pieceId, product: productName(piece.product || piece.product_name), size: piece.size, platform: piece.platform || channels[0], orderNumber: piece.orderNumber, image: getProductImage(piece.product || piece.product_name || '', piece.productId || piece.product_id), selected: selected.has(piece.pieceId) }))}>
                <PhotosInput
                  value={photos}
                  onChange={updatePhotos("live")}
                  workType={selectedLivePieces.some(piece => piece.workType !== "Cut" && piece.workType !== "cut") ? "Both" : "Cut"}
                  cameraOnly
                />
                <button
                  disabled={saving}
                  onClick={() => void submitLive()}
                  className="w-full rounded-xl bg-[#cdfc4c] py-3 font-black text-black disabled:opacity-50"
                >
                  {saving
                    ? "Submitting..."
                    : `Submit ${selectedLivePieces.length} ${selectedLivePieces.length === 1 ? "piece" : "pieces"} for QC`}
                </button>
                </QCSubmissionDialog>
              </>
            )}
          </section>
        ) : (
          <section className="mx-auto max-w-3xl space-y-4">
            <div>
              <h2 className="flex items-center gap-2 text-2xl font-black">
                <Shirt className="text-[#cdfc4c]" />
                Log Stitched Batch
              </h2>
              <p className="text-sm text-gray-400">
                Record daily production by size.
              </p>
            </div>
            <form
              onSubmit={submitBatch}
              className="space-y-4 rounded-2xl border border-gray-800 bg-[#111] p-4 sm:p-6"
            >
              <div className="grid gap-3 sm:grid-cols-2">
                <label className="text-xs font-bold uppercase text-gray-500">
                  Tailor
                  <select
                    value={tailor}
                    onChange={(event) => setTailor(event.target.value)}
                    className="mt-1 w-full rounded-lg border border-gray-800 bg-black px-3 py-3 text-sm font-normal text-white"
                  >
                    {tailors.map((item) => (
                      <option key={item}>{item}</option>
                    ))}
                  </select>
                </label>
                <label className="text-xs font-bold uppercase text-gray-500">
                  Platform
                  <select
                    value={batch.platform}
                    onChange={(event) =>
                      setBatch((current) => ({
                        ...current,
                        platform: event.target.value,
                      }))
                    }
                    className="mt-1 w-full rounded-lg border border-gray-800 bg-black px-3 py-3 text-sm font-normal text-white"
                  >
                    {channels.map((channel) => (
                      <option key={channel}>{channel}</option>
                    ))}
                  </select>
                </label>
                <label className="text-xs font-bold uppercase text-gray-500">
                  Product
                  <StylePicker
                    products={productCatalog}
                    value={batch.product}
                    onChange={(product) => setBatch((current) => ({ ...current, product }))}
                    className="mt-1 font-normal normal-case"
                  />
                </label>
                <label className="text-xs font-bold uppercase text-gray-500">
                  Order #
                  <input
                    value={batch.orderNumber}
                    onChange={(event) =>
                      setBatch((current) => ({
                        ...current,
                        orderNumber: event.target.value,
                      }))
                    }
                    className="mt-1 w-full rounded-lg border border-gray-800 bg-black px-3 py-3 text-sm font-normal text-white"
                  />
                </label>
                <label className="text-xs font-bold uppercase text-gray-500">
                  Date
                  <input
                    type="date"
                    value={batch.date}
                    onChange={(event) =>
                      setBatch((current) => ({
                        ...current,
                        date: event.target.value,
                      }))
                    }
                    className="mt-1 w-full rounded-lg border border-gray-800 bg-black px-3 py-3 text-sm font-normal text-white"
                  />
                </label>
                <label className="text-xs font-bold uppercase text-gray-500">
                  Work performed
                  <select
                    value={batch.workType}
                    onChange={(event) =>
                      setBatch((current) => ({
                        ...current,
                        workType: event.target.value as WorkType,
                        pieceRate: event.target.value === "Both" ? 250 : 120,
                      }))
                    }
                    className="mt-1 w-full rounded-lg border border-gray-800 bg-black px-3 py-3 text-sm font-normal text-white"
                  >
                    <option value="Both">Cutting & stitching</option>
                    <option value="Cut">Cutting only</option>
                    <option value="Stitch">Stitching only</option>
                  </select>
                </label>
              </div>
              <div>
                <p className="mb-2 text-center text-xs font-bold uppercase text-gray-500">
                  Quantities by size
                </p>
                <div className="grid grid-cols-4 gap-2 sm:grid-cols-7">
                  {sizes.map((size) => (
                    <label
                      key={size}
                      className="text-center text-[10px] font-bold text-gray-500"
                    >
                      {size}
                      <input
                        type="number"
                        min="0"
                        value={batch.sizes[size] || ""}
                        onChange={(event) =>
                          setBatch((current) => ({
                            ...current,
                            sizes: {
                              ...current.sizes,
                              [size]: Math.max(
                                0,
                                Number(event.target.value) || 0,
                              ),
                            },
                          }))
                        }
                        className="mt-1 w-full rounded-lg border border-gray-800 bg-black py-3 text-center text-white"
                      />
                    </label>
                  ))}
                </div>
              </div>
              <label className="block text-xs font-bold uppercase text-gray-500">
                Rate per piece
                <input
                  type="number"
                  min="0"
                  value={batch.pieceRate}
                  onChange={(event) =>
                    setBatch((current) => ({
                      ...current,
                      pieceRate: Math.max(0, Number(event.target.value) || 0),
                    }))
                  }
                  className="mt-1 w-full rounded-lg border border-gray-800 bg-black px-3 py-3 text-sm text-white"
                />
              </label>
              <p className="text-sm text-gray-400">No fabric deduction here. Photos and final QC approval are required before finished stock is recorded. BR/FC receipts are reference-only Tailoring stock.</p>
              <PhotosInput
                value={batchPhotos}
                onChange={updatePhotos("batch")}
                workType={batch.workType}
              />
              <button
                disabled={saving}
                className="w-full rounded-xl bg-[#cdfc4c] py-4 text-lg font-black text-black disabled:opacity-50"
              >
                {saving ? "Saving..." : "Submit batch for QC review"}
              </button>
            </form>
          </section>
        )}
      </div>
    </div>
  );
}
