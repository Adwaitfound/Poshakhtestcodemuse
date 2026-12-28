"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import TailorFloorStaff from "./TailorFloorStaff";
import StylePicker from "./StylePicker";
import { useTailorCatalog } from "./TailorMaterialFields";

import QCSubmissionDialog from "./QCSubmissionDialog";
import QCPhotoCapture from "./QCPhotoCapture";
import TailorProductionCosting from "./TailorProductionCosting";
import TailorOrderShortages from "./TailorOrderShortages";
import TailorProductImage from "./TailorProductImage";
import { useTailorProductImages, resolveTailorProductImage } from "@/lib/tailor-product-images";
import { liveSubmissionId } from "@/lib/tailor-submission";
import { elapsedProductionTime, firstProductionStart, moveLiveTask } from "@/lib/tailor-live";
import { createUuid } from "@/lib/create-uuid";
import { cleanTailorProductName, findTailorProduct, tailorProductKey } from "@/lib/tailor-product";
import { createReadPollingPolicy } from "@/lib/read-polling";
import { startTaskWork } from "@/lib/tailor-live-start";
import { notifyTailorFloorChanged, subscribeTailorFloorChanges } from "@/lib/tailor-floor-sync";
import { isOperationsManager } from "@/lib/team-access";
import {
  Activity,
  AlertCircle,
  BarChart3,
  Camera,
  CheckCircle,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  GripVertical,
  LayoutGrid,
  GalleryHorizontal,
  Clock,
  Download,
  Edit2,
  FileText,
  Image as ImageIcon,
  IndianRupee,
  ListTodo,
  Maximize,
  Minimize,
  MoreHorizontal,
  PenTool,
  Printer,
  RefreshCw,
  Save,
  Search,
  Scissors,
  Settings,
  Shirt,
  ShoppingBag,
  Trash2,
  Undo2,
  User,
  Wallet,
  X,
} from "lucide-react";

type Size = "XXS" | "XS" | "S" | "M" | "L" | "XL" | "XXL" | "Custom size";
type WorkType = "Both" | "Cut" | "Stitch";
type CollectionName = "ledger" | "priority_tasks" | "config";
type FloorDoc = {
  id: string;
  type?: string;
  date?: string;
  timestamp?: string;
  createdAt?: string;
  created_at?: string;
  status?: string;
  tailor?: string;
  product?: string;
  product_name?: string;
  productId?: string;
  product_id?: string;
  platform?: string;
  orderNumber?: string;
  order_number?: string;
  size?: string;
  quantity?: string | number;
  totalPieces?: string | number;
  amount?: string | number;
  pieceRate?: string | number;
  workType?: string;
  work_type?: string;
  assignee?: string;
  priority?: string | number;
  startedBy?: string;
  startedAt?: string;
  liveStartedAt?: string;
  liveSubmittedAt?: string;
  floorDeliveredAt?: string;
  subId?: string;
  qcStatus?: string;
  inventoryVersion?: number;
  taskStockWorkflow?: number;
  taskStockReceived?: boolean;
  costSnapshot?: { fabricUsed: number; fabricCostPerPiece: number; tailoringCostPerPiece: number; totalCostPerPiece: number };
  costingBatchId?: string;
  sku?: string;
  shopifyVariantId?: string;
  imageUrl?: string;
  dispatchBasis?: string;
  note?: string;
  imageUrls?: Partial<Record<keyof Photos, string | null>>;
  sampleId?: string;
  imagesLoaded?: boolean;
  sizes?: Record<string, string | number>;
  periodStart?: string;
  periodEnd?: string;
  tailors?: string[];
  products?: Product[];
  [field: string]: unknown;
};
type LiveFloorDoc = FloorDoc & { subId: string };
type Product = { id?: string; name: string; image?: string | null };
type InventoryRecord = {
  id?: unknown;
  type?: unknown;
  name?: unknown;
  imageUrl?: unknown;
  image?: unknown;
};

type Props = {
  inventoryItems?: unknown[];
  allOrders?: unknown[];
  userProfile?: { name?: string; role?: string; teamRole?: string; storeId?: string; teamMemberId?: string };
  onPendingSaveChange?: (pending: boolean) => void;
};

const SIZES: Size[] = ["XXS", "XS", "S", "M", "L", "XL", "XXL", "Custom size"];
const PLATFORMS = ["Shopify / Website", "Amazon", "Myntra", "BR", "FC"];
const WORK_TYPES: WorkType[] = ["Both", "Cut", "Stitch"];
const DEFAULT_TAILORS = ["Sajid", "Rustom"];
const EMPTY_SIZES: Record<Size, number> = {
  XXS: 0,
  XS: 0,
  S: 0,
  M: 0,
  L: 0,
  XL: 0,
  XXL: 0,
  "Custom size": 0,
};
const navItems = [
  { id: "tasks", label: "Tasks", icon: ListTodo },
  { id: "live", label: "Live", icon: Activity },
  { id: "add-batch", label: "Add Batch", icon: Shirt },
  { id: "production", label: "Production", icon: Scissors },

  { id: "stats", label: "Stats", icon: BarChart3 },
  { id: "ledger", label: "Ledger", icon: Wallet },
  { id: "pay", label: "Pay", icon: IndianRupee },
  { id: "sign-off", label: "Sign-Off", icon: PenTool },
  { id: "setup", label: "Setup", icon: Settings },
] as const;

type TabId = (typeof navItems)[number]["id"];
type Photos = { chest: string; waist: string; hip: string };

// Server lookup of the product's saved inventory photo; covers images added
// after the cached Tailor Floor image list was loaded.
function inventoryImageEndpoint(productId?: string | null) {
  return productId ? `/api/readymade/tailor/inventory/image?productId=${encodeURIComponent(productId)}` : null;
}

function today() {
  return new Date().toISOString().slice(0, 10);
}

function getPayCycleDates(offsetWeeks = 0) {
  const start = new Date();
  const daysSinceFriday = (start.getDay() + 2) % 7;
  start.setDate(start.getDate() - daysSinceFriday - offsetWeeks * 7);
  const end = new Date(start);
  end.setDate(start.getDate() + 6);
  return {
    start: start.toISOString().slice(0, 10),
    end: end.toISOString().slice(0, 10),
  };
}

function formatProductName(name?: string) {
  return cleanTailorProductName(name);
}

function normalizeWorkType(value?: string): WorkType {
  return value === "Cut" || value === "Stitch" ? value : "Both";
}

function hasLockedProductionDetails(entry?: FloorDoc) {
  return entry?.type === "production" && (entry.inventoryVersion === 1 || entry.taskStockReceived === true || entry.qcStatus === "approved");
}

function docDate(entry: FloorDoc) {
  return String(entry.date || entry.timestamp || "").slice(0, 10);
}

function isInventoryRecord(value: unknown): value is InventoryRecord {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

async function floorRequest(
  method: "POST" | "PATCH" | "DELETE",
  body?: Record<string, unknown>,
  query?: string,
) {
  const response = await fetch(
    `/api/readymade/tailor/floor-data${query || ""}`,
    {
      method,
      credentials: "include",
      headers: body ? { "Content-Type": "application/json" } : undefined,
      body: body ? JSON.stringify(body) : undefined,
    },
  );
  const result = await response.json().catch(() => ({}));
  if (!response.ok)
    throw new Error(result.error || "Tailor Floor request failed");
  return result;
}

function compressImage(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error("Could not read image"));
    reader.onload = () => {
      const image = new Image();
      image.onerror = () => reject(new Error("Could not process image"));
      image.onload = () => {
        const scale = Math.min(1, 800 / image.width);
        const canvas = document.createElement("canvas");
        canvas.width = Math.round(image.width * scale);
        canvas.height = Math.round(image.height * scale);
        const context = canvas.getContext("2d");
        if (!context)
          return reject(new Error("Image processing is unavailable"));
        context.drawImage(image, 0, 0, canvas.width, canvas.height);
        resolve(canvas.toDataURL("image/jpeg", 0.65));
      };
      image.src = String(reader.result);
    };
    reader.readAsDataURL(file);
  });
}

function SectionTitle({
  icon: Icon,
  title,
  subtitle,
}: {
  icon: React.ElementType;
  title: string;
  subtitle: string;
}) {
  return (
    <div>
      <h2 className="flex items-center gap-2 text-2xl font-black sm:text-3xl">
        <Icon className="shrink-0 text-[#cdfc4c]" />
        {title}
      </h2>
      <p className="mt-1 text-sm text-gray-400">{subtitle}</p>
    </div>
  );
}

function Panel({
  children,
  className = "",
}: {
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <section
      className={`rounded-2xl border border-gray-800 bg-[#111] ${className}`}
    >
      {children}
    </section>
  );
}

function SelectedProductPreview({
  product,
  label,
}: {
  product?: Product;
  label: string;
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
          {label}
        </p>
        <p className="break-words font-bold text-white">{product.name}</p>
      </div>
    </div>
  );
}

function platformTone(platform: string) {
  const normalized = platform.toLowerCase();
  if (normalized.includes("amazon")) {
    return {
      panel: "border-orange-900/50",
      header: "from-orange-500/15 to-transparent",
      title: "text-orange-300",
      accent: "text-orange-300",
    };
  }
  if (normalized.includes("myntra")) {
    return {
      panel: "border-rose-900/50",
      header: "from-rose-500/15 to-transparent",
      title: "text-rose-300",
      accent: "text-rose-300",
    };
  }
  return {
    panel: "border-emerald-900/50",
    header: "from-emerald-500/15 to-transparent",
    title: "text-emerald-300",
    accent: "text-[#cdfc4c]",
  };
}

function PhotoFields({
  photos,
  onChange,
  workType,
  cameraOnly = false,
}: {
  photos: Photos;
  onChange: (slot: keyof Photos, value: string) => void;
  workType: WorkType;
  cameraOnly?: boolean;
}) {
  const slots: (keyof Photos)[] =
    workType === "Cut" ? ["chest"] : ["chest", "waist", "hip"];
  return (
    <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
      {slots.map((slot) => (
        <div key={slot} className="space-y-2">
          <label className="block text-center text-[10px] font-bold uppercase tracking-widest text-gray-500">
            {workType === "Cut" ? "Fabric Proof" : slot}
          </label>
          {photos[slot] ? (
            <div className="relative h-28 overflow-hidden rounded-xl border border-[#cdfc4c]">
              <img
                src={photos[slot]}
                alt={`${slot} QC`}
                className="h-full w-full object-cover"
              />
              <button
                type="button"
                onClick={() => onChange(slot, "")}
                className="absolute right-2 top-2 rounded-full bg-rose-600 p-2 text-white"
                aria-label={`Remove ${slot} photo`}
              >
                <Trash2 size={14} />
              </button>
            </div>
          ) : cameraOnly ? (
            <QCPhotoCapture label={workType === "Cut" ? "fabric proof" : slot} onCapture={photo => onChange(slot, photo)} />
          ) : (
            <div className="grid grid-cols-2 items-start gap-2">
              <label
                className="relative flex h-28 cursor-pointer items-center justify-center rounded-xl border border-dashed border-gray-700 bg-black text-gray-400 hover:border-[#cdfc4c] hover:text-[#cdfc4c]"
                title="Choose a photo"
              >
                <ImageIcon size={19} />
                <input
                  type="file"
                  accept="image/*"
                  className="absolute inset-0 cursor-pointer opacity-0"
                  onChange={async (event) => {
                    const input = event.currentTarget;
                    const file = input.files?.[0];
                    if (file) onChange(slot, await compressImage(file));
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

function TailorFloorAdminDashboard({
  inventoryItems = [],
  userProfile,
  onPendingSaveChange,
}: Props) {
  const [activeTab, setActiveTab] = useState<TabId>("tasks");
  const [entries, setEntries] = useState<FloorDoc[]>([]);
  const [tasks, setTasks] = useState<FloorDoc[]>([]);
  const [approvalTasks, setApprovalTasks] = useState<FloorDoc[]>([]);
  const [productCorrection, setProductCorrection] = useState<{ taskId: string; product: string } | null>(null);
  const [costingView, setCostingView] = useState<"batches" | "plan" | "reports">("batches");
  const [costingPending, setCostingPending] = useState(false);
  const handleCostingPending = useCallback((pending: boolean) => {
    setCostingPending(pending);
    onPendingSaveChange?.(pending);
  }, [onPendingSaveChange]);
  const imageMetadata = useTailorProductImages();
  const [tailors, setTailors] = useState<string[]>(DEFAULT_TAILORS);
  const [configuredProducts, setConfiguredProducts] = useState<Product[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [ledgerLoading, setLedgerLoading] = useState(false);
  const [ledgerLoaded, setLedgerLoaded] = useState(false);
  const [ledgerLoadError, setLedgerLoadError] = useState("");
  const [message, setMessage] = useState("");
  const [approvalFailure, setApprovalFailure] = useState<{ id: string; message: string } | null>(null);
  const [selectedApprovals, setSelectedApprovals] = useState<Set<string>>(new Set());
  const [batchApprovalNote, setBatchApprovalNote] = useState("");
  const [approvalProductId, setApprovalProductId] = useState("");
  const [saving, setSaving] = useState(false);
  const [refreshTick, setRefreshTick] = useState(0);
  const [fullscreen, setFullscreen] = useState(false);
  const [selectedPieces, setSelectedPieces] = useState<Set<string>>(new Set());
  const [qcTailor, setQcTailor] = useState<string | null>(null);
  const [ledgerPhoto, setLedgerPhotoState] = useState<FloorDoc | null>(null);
  const [editingEntryId, setEditingEntryId] = useState("");
  const [batchSubmissionId, setBatchSubmissionId] = useState(() => createUuid());
  const [ledgerTailor, setLedgerTailor] = useState("All");
  const [ledgerView, setLedgerView] = useState("detailed");
  const [ledgerType, setLedgerType] = useState("all");
  const [ledgerSearch, setLedgerSearch] = useState("");
  const [ledgerStart, setLedgerStart] = useState(
    () =>
      `${new Date().getFullYear()}-${String(new Date().getMonth() + 1).padStart(2, "0")}-01`,
  );
  const [ledgerEnd, setLedgerEnd] = useState(today);
  const [taskSearch, setTaskSearch] = useState("");
  const [taskFilter, setTaskFilter] = useState("All");
  const [taskSort, setTaskSort] = useState("Priority");
  const [taskPlatformFilter, setTaskPlatformFilter] = useState("All");
  const [expandedPlatforms, setExpandedPlatforms] = useState<
    Record<string, boolean>
  >({});
  const [expandedTask, setExpandedTask] = useState("");
  const [liveTailorFilter, setLiveTailorFilter] = useState("All");
  const [liveView, setLiveView] = useState<"grid" | "carousel">("grid");
  const [liveClock, setLiveClock] = useState(Date.now);
  const [liveOrder, setLiveOrder] = useState<string[]>([]);
  const [draggedLiveTask, setDraggedLiveTask] = useState("");
  const liveOrderRevision = useRef(0);
  const liveOrderSaving = useRef(false);
  const liveCarousels = useRef(new Map<string, HTMLDivElement>());
  const [actioningTailor, setActioningTailor] = useState(DEFAULT_TAILORS[0]);
  const [taskForm, setTaskForm] = useState({
    product: "",
    size: "M" as Size,
    quantity: 1,
    platform: PLATFORMS[0],
    assignee: "Any",
    priority: "3",
    orderNumber: "",
    workType: "Both" as WorkType,
    pieceRate: 250,
  });
  const [editingTask, setEditingTask] = useState<FloorDoc | null>(null);
  const taskEditor = useRef<HTMLFormElement>(null);
  const linkedTaskEdit = Boolean(editingTask && (editingTask.linkedOrderId || editingTask.productionBatchId || ["Order demand", "Cut workflow"].includes(String(editingTask.createdBy))));
  const [batchForm, setBatchForm] = useState({
    date: today(),
    tailor: DEFAULT_TAILORS[0],
    product: "",
    platform: PLATFORMS[0],
    orderNumber: "",
    workType: "Both" as WorkType,
    pieceRate: 250,
    sizes: { ...EMPTY_SIZES },
  });
  const [batchPhotos, setBatchPhotos] = useState<Photos>({
    chest: "",
    waist: "",
    hip: "",
  });
  const [livePhotos, setLivePhotos] = useState<Photos>({
    chest: "",
    waist: "",
    hip: "",
  });
  const [payForm, setPayForm] = useState({
    date: today(),
    tailor: DEFAULT_TAILORS[0],
    amount: "",
    note: "",
    periodStart: getPayCycleDates(1).start,
    periodEnd: getPayCycleDates(1).end,
  });
  const [signOffTailor, setSignOffTailor] = useState(DEFAULT_TAILORS[0]);
  const [signOffStart, setSignOffStart] = useState(getPayCycleDates(0).start);
  const [signOffEnd, setSignOffEnd] = useState(getPayCycleDates(0).end);
  const [printFormat, setPrintFormat] = useState("a4");
  const [signatureLocked, setSignatureLocked] = useState(false);
  const [isDrawing, setIsDrawing] = useState(false);
  const signatureCanvas = useRef<HTMLCanvasElement>(null);
  const [teamText, setTeamText] = useState(DEFAULT_TAILORS.join("\n"));
  const [catalogText, setCatalogText] = useState("");
  const setupSnapshot = useRef({ teamText: DEFAULT_TAILORS.join("\n"), catalogText: "" });
  const [statsPeriod, setStatsPeriod] = useState("30days");
  const [reportForm, setReportForm] = useState({
    type: "ledger",
    startDate: `${new Date().getFullYear()}-${String(new Date().getMonth() + 1).padStart(2, "0")}-01`,
    endDate: today(),
    tailor: "All",
  });

  const inventoryCatalog = useTailorCatalog(inventoryItems);
  const { images, variantImages } = imageMetadata;
  const catalogFromInventory = useMemo(
    () =>
      inventoryCatalog.flatMap((item) => {
        if (!isInventoryRecord(item) || item.type !== "outfit") return [];
        return [
          {
            id: typeof item.id === "string" ? item.id : undefined,
            name: formatProductName(
              typeof item.name === "string" ? item.name : "",
            ),
            image:
              resolveTailorProductImage({ images, variantImages }, { productId: typeof item.id === "string" ? item.id : undefined }) ||
              (typeof item.imageUrl === "string"
                ? item.imageUrl
                : typeof item.image === "string"
                  ? item.image
                  : null),
            fallbackImage: inventoryImageEndpoint(typeof item.id === "string" ? item.id : undefined),
          },
        ];
      }),
    [inventoryCatalog, images, variantImages],
  );
  const products = [
    ...configuredProducts.map((product) => {
      const inventory = findTailorProduct(catalogFromInventory, { name: product.name });
      return { ...product, id: inventory?.id, image: inventory?.image || product.image, fallbackImage: inventory?.fallbackImage };
    }),
    ...catalogFromInventory.filter((item) => !configuredProducts.some((product) => tailorProductKey(product.name) === tailorProductKey(item.name))),
  ];
  const selectedTaskProduct = products.find(
    (product) => product.name === taskForm.product,
  );
  const selectedBatchProduct = products.find(
    (product) => product.name === batchForm.product,
  );
  const userName = userProfile?.name || "Workspace";
  const isManager = isOperationsManager(userProfile);
  const isAdmin = userProfile?.role === "admin" || isManager;
  const ledgerVisible = ["stats", "ledger", "pay", "sign-off", "setup"].includes(activeTab);

  useEffect(() => subscribeTailorFloorChanges(() => {
    setRefreshTick(value => value + 1);
  }), []);

  useEffect(() => {
    let active = true;
    const polling = createReadPollingPolicy();
    const fetchCollection = async (collection: CollectionName) => {
      const response = await fetch(
        `/api/readymade/tailor/floor-data?collection=${collection}${collection === "priority_tasks" ? "&active=true" : ""}`,
        { credentials: "include", cache: "no-store", signal: AbortSignal.timeout(15000) },
      );
      const result = await response.json();
      if (!response.ok)
        throw new Error(result.error || "Could not load Tailor Floor data");
      return (result.documents?.[collection] || []) as FloorDoc[];
    };
    const load = async () => {
      if (!polling.start(document.visibilityState === "visible")) return;
      const orderRevision = liveOrderRevision.current;
      try {
        const [allTasks, configDocuments] = await Promise.all([
          fetchCollection("priority_tasks"),
          fetchCollection("config"),
        ]);
        if (!active) return;
        const config = configDocuments.find(
          (item: FloorDoc) => item.id === "setup",
        ) as FloorDoc | undefined;
        const savedOrder = configDocuments.find(item => item.id === "live-priority")?.order;
        if (orderRevision === liveOrderRevision.current && !liveOrderSaving.current) {
          setLiveOrder(Array.isArray(savedOrder) ? savedOrder.filter((id): id is string => typeof id === "string") : []);
        }
        const configuredTailors = Array.isArray(config?.tailors)
          ? config.tailors.filter(
              (name): name is string => typeof name === "string",
            )
          : [];
        const nextTailors = configuredTailors.length
          ? configuredTailors
          : DEFAULT_TAILORS;
        const nextProducts = Array.isArray(config?.products)
          ? config.products
          : [];
        setApprovalTasks(allTasks.filter(task => task.status === "awaiting_approval" && task.platform === "Shopify / Website" && Number(task.quantity) > 0));
        setTasks(
          allTasks.filter(
            (task) =>
              !task.costingBatchId &&
              typeof task.status === "string" &&
              ["pending", "rejected", "in_progress"].includes(task.status) &&
              Number(task.quantity) > 0,
          ),
        );
        setTailors(nextTailors);
        setActioningTailor((current) =>
          nextTailors.includes(current)
            ? current
            : nextTailors.includes(userName)
              ? userName
              : nextTailors[0] || "",
        );
        setConfiguredProducts(nextProducts);
        const nextTeamText = nextTailors.join("\n");
        const nextCatalogText = nextProducts
            .map((item: Product) =>
              item.image ? `${item.name}\t${item.image}` : item.name,
            )
            .join("\n");
        const previousSetup = setupSnapshot.current;
        setTeamText(current => current === previousSetup.teamText ? nextTeamText : current);
        setCatalogText(current => current === previousSetup.catalogText ? nextCatalogText : current);
        setupSnapshot.current = { teamText: nextTeamText, catalogText: nextCatalogText };
        setBatchForm((current) => ({
          ...current,
          tailor: nextTailors.includes(current.tailor)
            ? current.tailor
            : nextTailors[0] || "",
        }));
        setPayForm((current) => ({
          ...current,
          tailor: nextTailors.includes(current.tailor)
            ? current.tailor
            : nextTailors[0] || "",
        }));
        setSignOffTailor((current) =>
          nextTailors.includes(current) ? current : nextTailors[0] || "",
        );
        setLoadError("");
        polling.success();
      } catch (error) {
        polling.failure();
        if (active) setLoadError((error as Error).message);
      } finally {
        if (active) setLoading(false);
      }
    };
    void load();
    const timer = window.setInterval(() => {
      void load();
    }, 60000);
    const resume = () => {
      if (document.visibilityState === "visible") setRefreshTick(value => value + 1);
    };
    window.addEventListener("focus", resume);
    window.addEventListener("online", resume);
    document.addEventListener("visibilitychange", resume);
    return () => {
      active = false;
      window.clearInterval(timer);
      window.removeEventListener("focus", resume);
      window.removeEventListener("online", resume);
      document.removeEventListener("visibilitychange", resume);
    };
  }, [refreshTick, userName]);

  useEffect(() => {
    if (localStorage.getItem("poshakh-live-view") === "carousel") setLiveView("carousel");
  }, []);

  useEffect(() => {
    if (activeTab !== "live") return;
    setLiveClock(Date.now());
    const timer = window.setInterval(() => setLiveClock(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [activeTab]);

  useEffect(() => {
    if (loading || !ledgerVisible) return;
    let active = true;
    const polling = createReadPollingPolicy();
    const loadLedger = async () => {
      if (!polling.start(document.visibilityState === "visible")) return;
      setLedgerLoading(true);
      setLedgerLoadError("");
      try {
        const response = await fetch(
          "/api/readymade/tailor/floor-data?collection=ledger",
          { credentials: "include", cache: "no-store", signal: AbortSignal.timeout(15000) },
        );
        const result = await response.json();
        if (!response.ok)
          throw new Error(result.error || "Could not load ledger history");
        if (!active) return;
        const ledger = (result.documents?.ledger || []) as FloorDoc[];
        setEntries(
          ledger.sort((a, b) =>
            String(b.timestamp || b.date || "").localeCompare(
              String(a.timestamp || a.date || ""),
            ),
          ),
        );
        setLedgerLoaded(true);
        polling.success();
      } catch (error) {
        polling.failure();
        if (active) setLedgerLoadError((error as Error).message);
      } finally {
        if (active) setLedgerLoading(false);
      }
    };
    void loadLedger();
    const timer = window.setInterval(() => { void loadLedger(); }, 60000);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [ledgerVisible, loading, refreshTick, userName]);

  useEffect(() => {
    if (message) {
      const timer = window.setTimeout(() => setMessage(""), 4000);
      return () => window.clearTimeout(timer);
    }
  }, [message]);

  const refresh = () => {
    setRefreshTick((value) => value + 1);
    notifyTailorFloorChanged();
  };
  const tell = (text: string) => setMessage(text);
  const saveDocument = async (
    collection: CollectionName,
    data: Record<string, unknown>,
    documentId?: string,
  ) => {
    await floorRequest("POST", { collection, documentId, data });
  };
  const fetchFullLedgerEntry = async (
    documentId: string,
  ): Promise<FloorDoc> => {
    const query = new URLSearchParams({
      collection: "ledger",
      documentId,
      includeImages: "true",
    });
    const response = await fetch(`/api/readymade/tailor/floor-data?${query}`, {
      credentials: "include",
      cache: "no-store",
    });
    const result = await response.json();
    if (!response.ok)
      throw new Error(result.error || "Unable to load QC photos");
    const entry = result.documents?.ledger?.[0] as FloorDoc | undefined;
    if (!entry) throw new Error("Ledger entry was not found");
    return entry;
  };
  const setLedgerPhoto = (entry: FloorDoc | null) => {
    if (!entry) {
      setLedgerPhotoState(null);
      return;
    }
    setLedgerPhotoState({ ...entry, imagesLoaded: false });
    void fetchFullLedgerEntry(entry.id)
      .then((fullEntry) => {
        setLedgerPhotoState((current) =>
          current?.id === entry.id
            ? { ...fullEntry, imagesLoaded: true }
            : current,
        );
      })
      .catch((error) => {
        tell((error as Error).message);
        setLedgerPhotoState((current) =>
          current?.id === entry.id
            ? { ...current, imagesLoaded: true }
            : current,
        );
      });
  };
  const patchDocument = async (
    collection: CollectionName,
    documentId: string,
    updates: Record<string, unknown>,
  ) => {
    await floorRequest("PATCH", { collection, documentId, updates });
  };
  const getProductPhoto = (name?: string, productId?: string | null) => {
    const product = findTailorProduct(products, { id: productId, name });
    const id = productId || product?.id;
    return {
      image: resolveTailorProductImage(imageMetadata, { productId: id, setupImageUrl: product?.image }),
      fallback: inventoryImageEndpoint(id),
    };
  };
  const getProductImage = (name?: string, productId?: string | null) => {
    const { image, fallback } = getProductPhoto(name, productId);
    return image || fallback;
  };

  const sortedTasks = useMemo(
    () =>
      tasks
        .filter((task) => {
          const statusVisible =
            task.status === "pending" || task.status === "rejected";
          const matchesPlatform =
            taskPlatformFilter === "All" ||
            (task.platform || PLATFORMS[0]) === taskPlatformFilter;
          const matchesSearch =
            !taskSearch ||
            `${task.product || task.product_name || ""} ${task.orderNumber || task.order_number || ""}`
              .toLowerCase()
              .includes(taskSearch.toLowerCase());
          const matchesUrgency =
            taskFilter !== "Urgent" || String(task.priority || "3") === "1";
          const matchesAssignee =
            taskFilter !== "Mine" ||
            (task.assignee || "Any") === userName ||
            task.assignee === "Any";
          return (
            statusVisible &&
            matchesPlatform &&
            matchesSearch &&
            matchesUrgency &&
            matchesAssignee
          );
        })
        .sort((a, b) => {
          if (taskSort === "Outfit")
            return formatProductName(a.product || a.product_name).localeCompare(
              formatProductName(b.product || b.product_name),
            );
          if (taskSort === "Date")
            return String(a.createdAt || a.created_at || "").localeCompare(
              String(b.createdAt || b.created_at || ""),
            );
          return (
            Number(a.priority || 3) - Number(b.priority || 3) ||
            String(a.createdAt || a.created_at || "").localeCompare(
              String(b.createdAt || b.created_at || ""),
            )
          );
        }),
    [tasks, taskPlatformFilter, taskSearch, taskFilter, taskSort, userName],
  );

  const taskGroups = useMemo(
    () =>
      sortedTasks.reduce<Record<string, FloorDoc[]>>((groups, task) => {
        const platform = task.platform || PLATFORMS[0];
        groups[platform] ||= [];
        groups[platform].push(task);
        return groups;
      }, {}),
    [sortedTasks],
  );

  const createTask = async (data: Record<string, unknown>) =>
    saveDocument("priority_tasks", {
      createdAt: new Date().toISOString(),
      ...data,
    });

  const approveShopifyTask = async (task: FloorDoc) => {
    if (!isAdmin || !window.confirm(`Approve production of ${task.quantity} ${task.product} (${task.size}) for Shopify order ${task.orderNumber}?`)) return;
    setSaving(true);
    try {
      const response = await fetch("/api/readymade/tailor/inventory", {
        method: "POST", credentials: "include", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "approve-shopify-task", taskId: task.id, quantity: Number(task.quantity) }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "Could not approve production request");
      tell(result.result?.approved ? "Production task approved." : "No production is required for this order now.");
      refresh();
    } catch (error) { tell((error as Error).message); }
    finally { setSaving(false); }
  };

  const correctShopifyTaskProduct = async (task: FloorDoc) => {
    const product = catalogFromInventory.find(item => item.name === productCorrection?.product);
    if (!isAdmin || productCorrection?.taskId !== task.id || !product?.id || !window.confirm(`Change product for Shopify order ${task.orderNumber} from ${task.product} to ${product.name}?`)) return;
    setSaving(true);
    try {
      const response = await fetch("/api/readymade/tailor/inventory", {
        method: "POST", credentials: "include", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "correct-shopify-task-product", taskId: task.id, productId: product.id, quantity: Number(task.quantity) }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "Could not change product");
      setProductCorrection(null);
      tell(result.result?.requiresProduction ? "Product corrected." : "Product corrected; no production is required for this order now.");
      refresh();
    } catch (error) { tell((error as Error).message); }
    finally { setSaving(false); }
  };

  const beginTaskEdit = (task: FloorDoc) => {
    setEditingTask(task);
    setTaskForm({
      product: formatProductName(task.product || task.product_name), size: (task.size || "M") as Size,
      quantity: Number(task.quantity) || 1, platform: task.platform || PLATFORMS[0],
      assignee: task.assignee || "Any", priority: String(task.priority || "3"),
      orderNumber: task.orderNumber || task.order_number || "", workType: (task.workType || task.work_type || "Both") as WorkType,
      pieceRate: Number(task.pieceRate ?? (normalizeWorkType(task.workType || task.work_type) === "Both" ? 250 : 120)),
    });
    taskEditor.current?.scrollIntoView({ behavior: "smooth", block: "center" });
  };

  const cancelTaskEdit = () => {
    setEditingTask(null);
    setTaskForm(current => ({ ...current, product: "", quantity: 1, orderNumber: "" }));
  };

  const manageTask = async (task: FloorDoc, taskAction: "edit" | "delete", updates?: Record<string, unknown>) => {
    const response = await fetch("/api/readymade/tailor/inventory", {
      method: "POST", credentials: "include", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "manage-task", taskId: task.id, taskAction, updates }),
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || "Could not update task");
    setSelectedPieces(current => new Set(Array.from(current).filter(id => !id.startsWith(`${task.id}-`))));
  };

  const deleteTask = async (task: FloorDoc) => {
    if (!isAdmin || !window.confirm(`Delete ${task.product || task.product_name} (${task.size}, ${task.quantity} pcs) from Tasks?${task.linkedOrderId ? " The customer order will remain." : ""}`)) return;
    setSaving(true);
    try {
      await manageTask(task, "delete");
      if (editingTask?.id === task.id) cancelTaskEdit();
      if (productCorrection?.taskId === task.id) setProductCorrection(null);
      tell("Task deleted.");
      refresh();
    } catch (error) { tell((error as Error).message); }
    finally { setSaving(false); }
  };

  const handleAssignTask = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!taskForm.product || !taskForm.size || taskForm.quantity < 1)
      return tell("Choose a product, size, and quantity.");
    if (!Number.isFinite(taskForm.pieceRate) || taskForm.pieceRate < 0)
      return tell("Enter a valid non-negative tailor rate per piece.");
    setSaving(true);
    try {
      const details = {
        productId: selectedTaskProduct?.id,
        product: formatProductName(taskForm.product),
        size: taskForm.size,
        quantity: taskForm.quantity,
        pieceRate: taskForm.pieceRate,
        platform: taskForm.platform,
        assignee: taskForm.assignee,
        priority: taskForm.priority,
        orderNumber: taskForm.orderNumber.trim(),
        workType: taskForm.workType,
      };
      if (editingTask) await manageTask(editingTask, "edit", linkedTaskEdit ? { assignee: taskForm.assignee, priority: taskForm.priority } : details);
      else await createTask({ ...details, status: "pending", createdBy: userName });
      setTaskForm((current) => ({
        ...current,
        product: "",
        quantity: 1,
        orderNumber: "",
      }));
      tell(editingTask ? "Task updated." : "Task assigned.");
      setEditingTask(null);
      refresh();
    } catch (error) {
      tell((error as Error).message);
    } finally {
      setSaving(false);
    }
  };

  const updateTaskPiece = async (
    task: FloorDoc,
    updates: Record<string, unknown>,
  ) => {
    setSaving(true);
    try {
      const quantity = Number(task.quantity) || 1;
      if (quantity <= 1)
        await patchDocument("priority_tasks", task.id, updates);
      else {
        await patchDocument("priority_tasks", task.id, {
          quantity: quantity - 1,
        });
        await createTask({ ...task, id: undefined, quantity: 1, ...updates });
      }
      refresh();
    } catch (error) {
      tell((error as Error).message);
    } finally {
      setSaving(false);
    }
  };

  const selectedTaskCounts = (source: FloorDoc[]) =>
    source.reduce<Record<string, { task: FloorDoc; count: number }>>(
      (groups, task) => {
        const count = Array.from(selectedPieces).filter((id) =>
          id.startsWith(`${task.id}-`),
        ).length;
        if (count) groups[task.id] = { task, count };
        return groups;
      },
      {},
    );

  const handleStartSelected = async (group: FloorDoc[]) => {
    const selected = selectedTaskCounts(group);
    if (!Object.keys(selected).length) return;
    try {
      if (Object.values(selected).some(({ task }) => task.costingBatchId)) return tell("Use Production to start this costed batch.");
      const assigned = new Set(Object.values(selected).map(({ task }) => task.assignee).filter((name): name is string => Boolean(name && name !== "Any")));
      if (assigned.size > 1) return tell("Start tasks assigned to different tailors separately.");
      const tailor = assigned.size ? Array.from(assigned)[0] : actioningTailor;
      if (!tailor || tailor === "Any") return tell("Choose the tailor starting this work.");
      if (!window.confirm(`Start selected tasks for ${tailor}? No fabric is deducted. Finished stock is recorded only after QC approval.`)) return;
      setSaving(true);
      try {
        await startTaskWork(createUuid(), tailor, Object.values(selected).map(({ task, count }) => ({ taskId: task.id, quantity: count })));
        setSelectedPieces(new Set());
        setActiveTab("live");
        tell("Selected work started in Live. No fabric deducted.");
        refresh();
      } finally { setSaving(false); }
    } catch (error) {
      tell((error as Error).message);
    }
  };

  const togglePiece = (id: string) =>
    setSelectedPieces((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  const openLiveQc = (tailor: string) => {
    setMessage("");
    setQcTailor(tailor);
  };

  const handleDropPiece = async (task: FloorDoc) => {
    if (task.liveStartRequestId) return tell("This work has a recorded Live start. Submit for QC or ask an administrator to undo the start first.");
    if (!window.confirm("Return this piece to the task queue?")) return;
    await updateTaskPiece(task, {
      status: "pending",
      startedBy: null,
      startedAt: null,
    });
    tell("Piece returned to queue.");
  };

  const undoLiveStart = async (task: FloorDoc) => {
    if (!isAdmin || saving) return;
    const stitch = (task.workType || "Both") === "Stitch";
    const issued = Number(task.liveStartedFabricMetres) || 0;
    let returnedMetres = 0;
    if (!stitch) {
      const entered = window.prompt(`Undo this Live start? Every piece started in this batch goes back to Tasks.\n\n${issued} m of fabric was recorded. How many metres are unused? This records usage only; stock is unchanged.`, String(issued));
      if (entered === null) return;
      returnedMetres = Number(entered);
      if (!Number.isFinite(returnedMetres) || returnedMetres < 0 || returnedMetres > issued) return tell(`Returned fabric must be between 0 and ${issued} m.`);
    } else if (!window.confirm("Undo this Stitch start? The pieces go back to Tasks.")) return;
    const reason = window.prompt("Reason for undoing this Live start:")?.trim();
    if (!reason || reason.length < 3) return tell("A reason is required to undo a Live start.");
    setSaving(true);
    try {
      const response = await fetch("/api/readymade/tailor/inventory", {
        method: "POST", credentials: "include", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "undo-live-start", requestId: createUuid(), taskId: task.id, returnedMetres, reason }),
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(result.error || "Could not undo this Live start");
      tell(stitch ? "Stitch start undone; pieces are back in Tasks." : `Live start undone: ${result.result?.returnedMetres ?? returnedMetres} m unused, ${result.result?.wastageMetres ?? 0} m recorded as wastage. Stock is unchanged.`);
      refresh();
    } catch (error) { tell((error as Error).message); }
    finally { setSaving(false); }
  };

  const liveTasks = useMemo(
    () =>
      tasks.filter(
        (task) =>
          task.status === "in_progress" &&
          (liveTailorFilter === "All" || task.startedBy === liveTailorFilter),
      ).sort((left, right) => {
        const leftRank = liveOrder.indexOf(left.id);
        const rightRank = liveOrder.indexOf(right.id);
        if (leftRank >= 0 || rightRank >= 0) return (leftRank < 0 ? Infinity : leftRank) - (rightRank < 0 ? Infinity : rightRank);
        return Number(left.priority || 3) - Number(right.priority || 3) || left.id.localeCompare(right.id);
      }),
    [tasks, liveTailorFilter, liveOrder],
  );
  const liveGroups = useMemo(
    () =>
      liveTasks.reduce<Record<string, LiveFloorDoc[]>>((groups, task) => {
        const tailor = task.startedBy || "Unassigned";
        groups[tailor] ||= [];
        for (let index = 0; index < (Number(task.quantity) || 1); index++)
          groups[tailor].push({ ...task, subId: `${task.id}-${index}` });
        return groups;
      }, {}),
    [liveTasks],
  );

  const reorderLive = async (tailor: string, dragged: string, target: string) => {
    if (liveOrderSaving.current || dragged === target) return;
    const tailorIds = new Set((liveGroups[tailor] || []).map(task => task.id));
    if (!tailorIds.has(dragged) || !tailorIds.has(target)) return;
    const allLive = tasks.filter(task => task.status === "in_progress");
    const currentOrder = [...liveOrder.filter(id => allLive.some(task => task.id === id)), ...allLive.filter(task => !liveOrder.includes(task.id)).sort((left, right) => Number(left.priority || 3) - Number(right.priority || 3) || left.id.localeCompare(right.id)).map(task => task.id)];
    const nextOrder = moveLiveTask(currentOrder, dragged, target);
    liveOrderSaving.current = true;
    liveOrderRevision.current++;
    setSaving(true);
    setLiveOrder(nextOrder);
    setDraggedLiveTask("");
    try {
      await saveDocument("config", { order: nextOrder }, "live-priority");
      tell("Live priority saved.");
    } catch (error) {
      setLiveOrder(currentOrder);
      tell(`Priority not saved: ${(error as Error).message}`);
    } finally {
      liveOrderRevision.current++;
      liveOrderSaving.current = false;
      setSaving(false);
      refresh();
    }
  };

  const handleSubmitLive = async (tailor: string) => {
    const pieces = (liveGroups[tailor] || []).filter((task) =>
      selectedPieces.has(task.subId),
    );
    if (!pieces.length) return tell("Select pieces to submit.");
    if (pieces.some(task => task.costingBatchId)) return tell("Use Production → Receive / QC for this costed batch.");
    const needsFullQc = pieces.some(
      (task) => task.workType !== "Cut" && task.workType !== "cut",
    );
    if (
      !livePhotos.chest ||
      (needsFullQc && (!livePhotos.waist || !livePhotos.hip))
    )
      return tell(
        needsFullQc ? "Add all three QC photos." : "Add a fabric proof photo.",
      );
    setSaving(true);
    try {
      const groups = pieces.reduce<Record<string, FloorDoc[]>>(
        (result, task) => {
          const key = JSON.stringify([task.productId ?? task.product_id ?? "", task.product ?? task.product_name ?? "", task.orderNumber ?? task.order_number ?? "", task.workType || "Both", task.platform || PLATFORMS[0], task.productionBatchId || "", task.liveStartRequestId || "", Number(task.pieceRate ?? (normalizeWorkType(task.workType) === "Both" ? 250 : 120))]);
          result[key] ||= [];
          result[key].push(task);
          return result;
        },
        {},
      );
      for (const [key, group] of Object.entries(groups)) {
        const [, product, orderNumber, workType] = JSON.parse(key) as string[];
        const first = group[0];
        const sizes = group.reduce<Record<string, number>>((result, task) => {
          if (task.size) result[task.size] = (result[task.size] || 0) + 1;
          return result;
        }, {});
        const pieceRate = Number(
          first.pieceRate ?? (workType === "Both" ? 250 : 120),
        );
        const totalPieces = group.length;
        await saveDocument("ledger", {
          liveStartedAt: firstProductionStart(group),
          liveSubmittedAt: new Date().toISOString(),
          livePieceStarts: group.map(task => ({ taskId: task.id, size: task.size, startedAt: task.startedAt || null })),
          productId: first.productId ?? first.product_id,
          productionBatchId: first.productionBatchId,
          liveStartRequestId: first.liveStartRequestId,
          sourceTasks: Array.from(new Set(group.map((task) => task.id))).map((taskId) => ({ taskId, quantity: group.filter((task) => task.id === taskId).length })),
          date: today(),
          tailor,
          product,
          platform: first.platform || PLATFORMS[0],
          orderNumber,
          sizes,
          pieceRate,
          workType,
          type: "production",
          totalPieces,
          amount: totalPieces * pieceRate,
          imageUrls: livePhotos,
          qcStatus: "pending",
          timestamp: new Date().toISOString(),
        }, await liveSubmissionId(group));
      }
      setSelectedPieces(new Set());
      setLivePhotos({ chest: "", waist: "", hip: "" });
      setQcTailor(null);
      tell("Production submitted for QC.");
      refresh();
    } catch (error) {
      tell((error as Error).message);
    } finally {
      setSaving(false);
    }
  };

  const handlePhotoChange =
    (stateSetter: React.Dispatch<React.SetStateAction<Photos>>) =>
    (slot: keyof Photos, value: string) =>
      stateSetter((current) => ({ ...current, [slot]: value }));

  const handleBatchSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    const sizes = Object.fromEntries(
      Object.entries(batchForm.sizes).filter(
        ([, quantity]) => Number(quantity) > 0,
      ),
    );
    const totalPieces = Object.values(sizes).reduce(
      (total, quantity) => total + Number(quantity),
      0,
    );
    if (!batchForm.tailor || !batchForm.product || !totalPieces)
      return tell("Select a tailor and style, then enter a quantity.");
    if (!Number.isFinite(batchForm.pieceRate) || batchForm.pieceRate < 0)
      return tell("Enter a valid non-negative tailor rate per piece.");
    const needsFullQc = batchForm.workType !== "Cut";
    if (
      !batchPhotos.chest ||
      (needsFullQc && (!batchPhotos.waist || !batchPhotos.hip))
    )
      return tell(
        needsFullQc ? "Add all three QC photos." : "Add a fabric proof photo.",
      );
    setSaving(true);
    try {
      const previous = entries.find((entry) => entry.id === editingEntryId);
      const imageUrls = Object.fromEntries(
        (["chest", "waist", "hip"] as const).map((slot) => [
          slot,
          batchPhotos[slot] || previous?.imageUrls?.[slot] || null,
        ]),
      );
      const entry = {
        productId: selectedBatchProduct?.id ?? null,
        date: batchForm.date,
        tailor: batchForm.tailor,
        product: formatProductName(batchForm.product),
        platform: batchForm.platform,
        orderNumber: batchForm.orderNumber,
        sizes,
        pieceRate: Number(batchForm.pieceRate),
        workType: batchForm.workType,
        totalPieces,
        amount: totalPieces * Number(batchForm.pieceRate),
        imageUrls,
        qcStatus: previous?.qcStatus || "pending",
        timestamp: new Date().toISOString(),
      };
      if (editingEntryId) await patchDocument("ledger", editingEntryId, hasLockedProductionDetails(previous)
        ? { imageUrls: batchPhotos, date: batchForm.date, ...(previous?.taskStockWorkflow === 2 ? { pieceRate: Number(batchForm.pieceRate) } : {}) }
        : entry);
      else await saveDocument("ledger", { ...entry, type: "production" }, batchSubmissionId);
      setEditingEntryId("");
      setBatchSubmissionId(createUuid());
      setBatchPhotos({ chest: "", waist: "", hip: "" });
      setBatchForm((current) => ({
        ...current,
        date: today(),
        product: "",
        orderNumber: "",
        sizes: { ...EMPTY_SIZES },
      }));
      tell(
        editingEntryId
          ? "Production entry updated."
          : "Batch submitted for QC.",
      );
      refresh();
      if (isAdmin) setActiveTab("ledger");
    } catch (error) {
      tell((error as Error).message);
    } finally {
      setSaving(false);
    }
  };

  const filteredEntries = useMemo(
    () =>
      entries
        .filter((entry) => {
          const date = docDate(entry);
          const matchesDate =
            (!ledgerStart || date >= ledgerStart) &&
            (!ledgerEnd || date <= ledgerEnd);
          const matchesTailor =
            ledgerTailor === "All" || entry.tailor === ledgerTailor;
          const matchesType =
            ledgerType === "all" ||
            (ledgerType === "credits"
              ? entry.type === "production"
              : entry.type === "payment");
          const query = ledgerSearch.toLowerCase().trim();
          const matchesSearch =
            !query ||
            `${entry.tailor || ""} ${entry.product || ""} ${entry.note || ""} ${entry.orderNumber || ""}`
              .toLowerCase()
              .includes(query);
          return matchesDate && matchesTailor && matchesType && matchesSearch;
        })
        .sort((a, b) => docDate(b).localeCompare(docDate(a))),
    [entries, ledgerStart, ledgerEnd, ledgerTailor, ledgerType, ledgerSearch],
  );

  const eligibleEntries = (source: FloorDoc[]) =>
    source.filter(
      (entry) => entry.type === "production" && entry.qcStatus !== "rejected",
    );
  const lifetimeEarned = (tailor?: string) =>
    eligibleEntries(entries)
      .filter((entry) => !tailor || entry.tailor === tailor)
      .reduce((sum, entry) => sum + Number(entry.amount || 0), 0);
  const lifetimePaid = (tailor?: string) =>
    entries
      .filter(
        (entry) =>
          entry.type === "payment" && (!tailor || entry.tailor === tailor),
      )
      .reduce((sum, entry) => sum + Number(entry.amount || 0), 0);
  const totalPieces = (source: FloorDoc[]) =>
    eligibleEntries(source).reduce(
      (sum, entry) => sum + Number(entry.totalPieces || 0),
      0,
    );

  const handlePaySubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    const amount = Number(payForm.amount);
    if (!payForm.tailor || !Number.isFinite(amount) || amount <= 0)
      return tell("Enter a tailor and a payment amount above zero.");
    setSaving(true);
    try {
      const payment = {
        ...payForm,
        amount,
        type: "payment",
        timestamp: new Date().toISOString(),
      };
      if (editingEntryId)
        await patchDocument("ledger", editingEntryId, payment);
      else await saveDocument("ledger", payment);
      setEditingEntryId("");
      setPayForm((current) => ({
        ...current,
        amount: "",
        note: "",
        date: today(),
      }));
      tell("Payment logged.");
      refresh();
      setActiveTab("ledger");
    } catch (error) {
      tell((error as Error).message);
    } finally {
      setSaving(false);
    }
  };

  const editEntry = async (entry: FloorDoc) => {
    setEditingEntryId(entry.id);
    if (entry.type === "payment") {
      setPayForm({
        date: entry.date || today(),
        tailor: entry.tailor || tailors[0] || "",
        amount: String(entry.amount || ""),
        note: entry.note || "",
        periodStart: entry.periodStart || getPayCycleDates(1).start,
        periodEnd: entry.periodEnd || getPayCycleDates(1).end,
      });
      setActiveTab("pay");
    } else {
      setSaving(true);
      try {
        const fullEntry = await fetchFullLedgerEntry(entry.id);
        setBatchForm({
          date: fullEntry.date || today(),
          tailor: fullEntry.tailor || "",
          product: fullEntry.product || "",
          platform: fullEntry.platform || PLATFORMS[0],
          orderNumber: fullEntry.orderNumber || "",
          workType: normalizeWorkType(fullEntry.workType),
          pieceRate: Number(fullEntry.pieceRate ?? (normalizeWorkType(fullEntry.workType) === "Both" ? 250 : 120)),
          sizes: { ...EMPTY_SIZES, ...(fullEntry.sizes || {}) },
        });
        setBatchPhotos({
          chest: fullEntry.imageUrls?.chest || "",
          waist: fullEntry.imageUrls?.waist || "",
          hip: fullEntry.imageUrls?.hip || "",
        });
        setActiveTab("add-batch");
      } catch (error) {
        tell((error as Error).message);
      } finally {
        setSaving(false);
      }
    }
  };

  const mergeLedgerDocuments = (documents: Array<Record<string, unknown> & { id: string }>) => {
    const updates = new Map(documents.map(item => {
      const document: Record<string, unknown> = { ...item };
      delete document.imageUrls;
      return [item.id, document];
    }));
    setEntries(current => current.map(item => updates.has(item.id) ? { ...item, ...updates.get(item.id) } as FloorDoc : item));
  };

  const approveSelected = async (candidates: FloorDoc[]) => {
    const chosen = candidates.filter(entry => selectedApprovals.has(entry.id));
    if (!isAdmin || !chosen.length) return;
    const pieces = chosen.reduce((sum, entry) => sum + Number(entry.totalPieces || 0), 0);
    if (!window.confirm(`Approve QC for ${chosen.length} entries (${pieces} pieces)? Shopify, Amazon and Myntra pieces are added to Online Readymade stock; BR/FC are recorded as reference-only Tailoring stock. Cut-only and older entries add no stock. No fabric is deducted.`)) return;
    setApprovalFailure(null);
    setSaving(true);
    try {
      const response = await fetch("/api/readymade/tailor/ledger-approve", {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ids: chosen.map(entry => entry.id) }),
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(result.error || "Approval failed");
      const results = (Array.isArray(result.results) ? result.results : []) as Array<{ id: string; ok: boolean; document?: Record<string, unknown>; error?: string }>;
      const approved = results.filter(item => item.ok);
      const failed = results.filter(item => !item.ok);
      mergeLedgerDocuments(approved.map(item => ({ ...(item.document || {}), id: item.id, qcStatus: "approved" })));
      setSelectedApprovals(new Set(failed.map(item => item.id)));
      if (failed.length) {
        const names = failed.map(item => {
          const entry = chosen.find(candidate => candidate.id === item.id);
          return `${formatProductName(entry?.product)} (${entry?.tailor || "?"}): ${item.error}`;
        });
        setBatchApprovalNote(`${approved.length} approved. ${failed.length} not approved (still selected): ${names.join("; ")}. For samples/new designs use ··· → Send to Samples; for store custom orders use ··· → Edit entry → BR/FC.`);
      } else {
        setBatchApprovalNote("");
        tell(`${approved.length} entries approved. Stock recorded where applicable.`);
      }
      if (approved.length) notifyTailorFloorChanged({ refreshSelf: false });
    } catch (error) {
      setBatchApprovalNote(`${(error as Error).message}. Nothing was approved by this attempt; try again.`);
    } finally {
      setSaving(false);
    }
  };

  const approveEntry = async (
    entry: FloorDoc,
    qcStatus: "approved" | "rejected",
  ) => {
    const stockDestination = entry.platform === "BR" || entry.platform === "FC"
      ? `${entry.platform} reference-only Tailoring stock`
      : "Online Readymade stock";
    const recordsStock = Number(entry.taskStockWorkflow) === 2 && entry.workType !== "Cut";
    if (
      !window.confirm(
        qcStatus === "approved" && recordsStock
          ? `Approve QC and record ${entry.totalPieces} finished pieces in ${stockDestination}? Photos and ledger are required. No fabric will be deducted.`
          : `${qcStatus === "approved" ? "Approve" : "Reject"} this production entry?`,
      )
    )
      return;
    setApprovalFailure(null);
    setApprovalProductId("");
    setSaving(true);
    try {
      const result = await floorRequest("PATCH", { collection: "ledger", documentId: entry.id, updates: { qcStatus } });
      mergeLedgerDocuments([{ ...(isInventoryRecord(result.document) ? result.document : {}), id: entry.id, qcStatus }]);
      setSelectedApprovals(current => { const next = new Set(current); next.delete(entry.id); return next; });
      tell(qcStatus === "approved" ? recordsStock ? `QC approved. Finished pieces recorded in ${stockDestination}.` : "Batch approved. No finished stock added for Cut-only or historical work." : "Batch rejected. No stock added.");
      notifyTailorFloorChanged({ refreshSelf: false });
    } catch (error) {
      setApprovalFailure({ id: entry.id, message: (error as Error).message });
    } finally {
      setSaving(false);
    }
  };

  const canSendToSamples = (entry: FloorDoc) =>
    entry.type === "production" && (entry.qcStatus === "pending" || entry.qcStatus === "rejected")
    && entry.workType !== "Cut" && !["BR", "FC"].includes(entry.platform || "") && Number(entry.taskStockWorkflow) === 2;

  const sendToSamples = async (entry: FloorDoc) => {
    if (!isAdmin || !window.confirm(`Send ${entry.totalPieces} piece(s) by ${entry.tailor} to Samples as an unnamed sample?\n\nQC is approved and the tailor is paid ₹${Number(entry.amount || 0).toLocaleString()}. No sellable stock is added now — rename it in Samples, then use Add to Inventory.`)) return;
    setApprovalFailure(null);
    setSaving(true);
    try {
      const response = await fetch("/api/readymade/tailor/send-to-samples", {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: entry.id }),
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(result.error || "Could not send to Samples");
      mergeLedgerDocuments([{ ...(isInventoryRecord(result.document) ? result.document : {}), id: entry.id, qcStatus: "approved" }]);
      setSelectedApprovals(current => { const next = new Set(current); next.delete(entry.id); return next; });
      tell("Sent to Samples. Rename it there and use Add to Inventory when ready.");
      notifyTailorFloorChanged({ refreshSelf: false });
    } catch (error) {
      setApprovalFailure({ id: entry.id, message: (error as Error).message });
    } finally {
      setSaving(false);
    }
  };

  const matchApprovalProduct = async (entry: FloorDoc) => {
    const product = inventoryCatalog.find(item => isInventoryRecord(item) && item.type === "outfit" && item.id === approvalProductId);
    if (!isInventoryRecord(product) || typeof product.id !== "string" || typeof product.name !== "string") {
      setApprovalFailure({ id: entry.id, message: "Select an existing Online Readymade outfit. No stock has been changed." });
      return;
    }
    setSaving(true);
    try {
      await patchDocument("ledger", entry.id, { productId: product.id, product: product.name });
      setApprovalFailure(null);
      setApprovalProductId("");
      tell("Online outfit linked. Review the entry, then approve QC. No stock has been added yet.");
      refresh();
    } catch (error) {
      setApprovalFailure({ id: entry.id, message: (error as Error).message });
    } finally {
      setSaving(false);
    }
  };

  const deleteEntry = async (entry: FloorDoc) => {
    if (entry.type === "production" && hasLockedProductionDetails(entry)) return tell("Approved stock entries cannot be deleted. You can correct the tailor rate without changing stock.");
    if (!window.confirm(entry.type === "production"
      ? "Delete this pending ledger entry? It will be voided with an audit record. Its work will NOT return to Live and no stock will change."
      : "Permanently delete this ledger entry?")) return;
    setSaving(true);
    try {
      await floorRequest(
        "DELETE",
        undefined,
        `?collection=ledger&documentId=${encodeURIComponent(entry.id)}`,
      );
      tell(entry.type === "production" ? "Ledger entry voided. Work was not returned to Live." : "Ledger entry deleted.");
      refresh();
    } catch (error) {
      tell((error as Error).message);
    } finally {
      setSaving(false);
    }
  };

  const saveSetup = async () => {
    const nextTailors = Array.from(
      new Set(
        teamText
          .split("\n")
          .map((item) => item.trim())
          .filter(Boolean),
      ),
    );
    const nextProducts = catalogText
      .split("\n")
      .map((line) => {
        const urlStart = line.search(/https?:\/\//i);
        const name = (
          urlStart >= 0 ? line.slice(0, urlStart) : line.split(/[\t,]/)[0]
        )
          .replace(/[\t,:\-\s]+$/, "")
          .trim();
        const image =
          urlStart >= 0
            ? line.slice(urlStart).trim()
            : line.split(/[\t,]/)[1]?.trim();
        return name ? { name, image: image || null } : null;
      })
      .filter(Boolean) as Product[];
    if (!nextTailors.length)
      return tell("Add at least one tailor before saving.");
    setSaving(true);
    try {
      await saveDocument(
        "config",
        {
          tailors: nextTailors,
          products: nextProducts,
          updatedAt: new Date().toISOString(),
        },
        "setup",
      );
      setTailors(nextTailors);
      setConfiguredProducts(nextProducts);
      tell("Tailor team and product catalog saved.");
      refresh();
    } catch (error) {
      tell((error as Error).message);
    } finally {
      setSaving(false);
    }
  };

  const downloadReport = () => {
    const source = entries.filter((entry) => {
      const date = docDate(entry);
      return (
        date >= reportForm.startDate &&
        date <= reportForm.endDate &&
        (reportForm.tailor === "All" || entry.tailor === reportForm.tailor)
      );
    });
    if (!source.length) return tell("No data found for this report.");
    const csvCell = (value: unknown) =>
      `"${String(value ?? "").replace(/"/g, '""')}"`;
    let rows: unknown[][];
    if (reportForm.type === "settlement") {
      rows = [["Tailor", "Pieces", "Earned", "Paid", "Pending"]];
      for (const tailor of reportForm.tailor === "All"
        ? tailors
        : [reportForm.tailor]) {
        const tailorRows = source.filter((entry) => entry.tailor === tailor);
        const pieces = totalPieces(tailorRows);
        const earned = eligibleEntries(tailorRows).reduce(
          (sum, entry) => sum + Number(entry.amount || 0),
          0,
        );
        const paid = tailorRows
          .filter((entry) => entry.type === "payment")
          .reduce((sum, entry) => sum + Number(entry.amount || 0), 0);
        rows.push([tailor, pieces, earned, paid, earned - paid]);
      }
    } else if (reportForm.type === "production") {
      rows = [["Platform", "Product", "Pieces", "Value"]];
      for (const entry of eligibleEntries(source))
        rows.push([
          entry.platform || PLATFORMS[0],
          entry.product,
          entry.totalPieces,
          entry.amount,
        ]);
    } else {
      rows = [
        [
          "Date",
          "Tailor",
          "Type",
          "Platform",
          "Product",
          "Quantity",
          "Rate",
          "Amount",
          "Note",
        ],
      ];
      for (const entry of source)
        rows.push([
          docDate(entry),
          entry.tailor,
          entry.type,
          entry.platform || "",
          entry.product || "",
          entry.totalPieces || "",
          entry.pieceRate || "",
          entry.amount || "",
          entry.note || "",
        ]);
    }
    const csv = rows.map((row) => row.map(csvCell).join(",")).join("\r\n");
    const blobUrl = URL.createObjectURL(
      new Blob([csv], { type: "text/csv;charset=utf-8" }),
    );
    const link = document.createElement("a");
    link.href = blobUrl;
    link.download = `poshakh_${reportForm.type}_${reportForm.startDate}_to_${reportForm.endDate}.csv`;
    link.click();
    URL.revokeObjectURL(blobUrl);
  };

  const statStart = useMemo(() => {
    const now = new Date();
    const start = new Date(now);
    if (statsPeriod === "7days") start.setDate(now.getDate() - 7);
    else if (statsPeriod === "30days") start.setDate(now.getDate() - 30);
    else if (statsPeriod === "thisMonth") start.setDate(1);
    else if (statsPeriod === "lastMonth") {
      start.setMonth(now.getMonth() - 1, 1);
      now.setDate(0);
    } else start.setFullYear(1970);
    return {
      start: start.toISOString().slice(0, 10),
      end: now.toISOString().slice(0, 10),
    };
  }, [statsPeriod]);
  const statEntries = entries.filter(
    (entry) =>
      docDate(entry) >= statStart.start &&
      docDate(entry) <= statStart.end &&
      entry.type === "production",
  );
  const statApproved = eligibleEntries(statEntries);
  const statRejected = statEntries.filter(
    (entry) => entry.qcStatus === "rejected",
  );
  const statPieces = totalPieces(statApproved);
  const rejectedPieces = statRejected.reduce(
    (sum, entry) => sum + Number(entry.totalPieces || 0),
    0,
  );
  const attemptedPieces = statPieces + rejectedPieces;
  const rejectRate = attemptedPieces
    ? ((100 * rejectedPieces) / attemptedPieces).toFixed(1)
    : "0.0";
  const tailorStats = tailors
    .map((name) => ({
      name,
      pieces: totalPieces(
        statApproved.filter((entry) => entry.tailor === name),
      ),
      value: statApproved
        .filter((entry) => entry.tailor === name)
        .reduce((sum, entry) => sum + Number(entry.amount || 0), 0),
    }))
    .sort((a, b) => b.pieces - a.pieces);
  const platformStats = statApproved.reduce<Record<string, number>>(
    (counts, entry) => {
      const key = entry.platform || PLATFORMS[0];
      counts[key] = (counts[key] || 0) + Number(entry.totalPieces || 0);
      return counts;
    },
    {},
  );
  const productStats = statApproved.reduce<Record<string, number>>(
    (counts, entry) => {
      const key = formatProductName(entry.product);
      counts[key] = (counts[key] || 0) + Number(entry.totalPieces || 0);
      return counts;
    },
    {},
  );
  const topProducts = Object.entries(productStats)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 5);

  const ledgerTotals = filteredEntries.reduce(
    (totals, entry) => {
      if (entry.type === "production" && entry.qcStatus !== "rejected") {
        totals.earned += Number(entry.amount || 0);
        totals.pieces += Number(entry.totalPieces || 0);
      }
      if (entry.type === "payment") totals.paid += Number(entry.amount || 0);
      return totals;
    },
    { earned: 0, paid: 0, pieces: 0 },
  );
  const ledgerAggregates = filteredEntries
    .filter(
      (entry) => entry.type === "production" && entry.qcStatus !== "rejected",
    )
    .reduce<
      Record<
        string,
        { pieces: number; value: number; sizes: Record<string, number> }
      >
    >((groups, entry) => {
      const key =
        ledgerView === "platform"
          ? entry.platform || PLATFORMS[0]
          : formatProductName(entry.product);
      groups[key] ||= { pieces: 0, value: 0, sizes: {} };
      groups[key].pieces += Number(entry.totalPieces || 0);
      groups[key].value += Number(entry.amount || 0);
      for (const [size, quantity] of Object.entries(entry.sizes || {}))
        groups[key].sizes[size] =
          (groups[key].sizes[size] || 0) + Number(quantity || 0);
      return groups;
    }, {});
  const sortedLedgerAggregates = Object.entries(ledgerAggregates).sort(
    (left, right) => right[1].value - left[1].value,
  );
  const selectedLedgerEntries =
    ledgerTailor === "All"
      ? entries
      : entries.filter((entry) => entry.tailor === ledgerTailor);
  const pendingBalance = selectedLedgerEntries.reduce(
    (balance, entry) =>
      balance +
      (entry.type === "production" && entry.qcStatus !== "rejected"
        ? Number(entry.amount || 0)
        : entry.type === "payment"
          ? -Number(entry.amount || 0)
          : 0),
    0,
  );
  const periodEarned = eligibleEntries(
    entries.filter(
      (entry) =>
        entry.tailor === payForm.tailor &&
        docDate(entry) >= payForm.periodStart &&
        docDate(entry) <= payForm.periodEnd,
    ),
  ).reduce((sum, entry) => sum + Number(entry.amount || 0), 0);
  const periodPieces = totalPieces(
    eligibleEntries(
      entries.filter(
        (entry) =>
          entry.tailor === payForm.tailor &&
          docDate(entry) >= payForm.periodStart &&
          docDate(entry) <= payForm.periodEnd,
      ),
    ),
  );
  const tailorBalance =
    lifetimeEarned(payForm.tailor) - lifetimePaid(payForm.tailor);
  const signOffEntries = entries.filter(
    (entry) =>
      entry.tailor === signOffTailor &&
      docDate(entry) >= signOffStart &&
      docDate(entry) <= signOffEnd,
  );
  const signOffProduction = signOffEntries.filter(
    (entry) => entry.type === "production",
  );
  const signOffPayments = signOffEntries.filter(
    (entry) => entry.type === "payment",
  );
  const signOffEarned = signOffProduction
    .filter((entry) => entry.qcStatus !== "rejected")
    .reduce((sum, entry) => sum + Number(entry.amount || 0), 0);
  const signOffPaid = signOffPayments.reduce(
    (sum, entry) => sum + Number(entry.amount || 0),
    0,
  );

  const clearSignature = () => {
    const context = signatureCanvas.current?.getContext("2d");
    if (context && signatureCanvas.current)
      context.clearRect(
        0,
        0,
        signatureCanvas.current.width,
        signatureCanvas.current.height,
      );
    setSignatureLocked(false);
  };
  const drawSignature = (event: React.PointerEvent<HTMLCanvasElement>) => {
    if (!isDrawing || signatureLocked || !signatureCanvas.current) return;
    const canvas = signatureCanvas.current;
    const bounds = canvas.getBoundingClientRect();
    const context = canvas.getContext("2d");
    if (!context) return;
    context.lineWidth = 4;
    context.lineCap = "round";
    context.strokeStyle = "#111";
    context.lineTo(
      ((event.clientX - bounds.left) * canvas.width) / bounds.width,
      ((event.clientY - bounds.top) * canvas.height) / bounds.height,
    );
    context.stroke();
  };

  const renderTaskGroup = (platform: string, platformTasks: FloorDoc[]) => {
    const groups = platformTasks.reduce<Record<string, FloorDoc[]>>(
      (result, task) => {
        const key = `${formatProductName(task.product || task.product_name)}|${task.workType || task.work_type || "Both"}`;
        result[key] ||= [];
        result[key].push(task);
        return result;
      },
      {},
    );
    const orderedGroups = Object.entries(groups).sort(([, left], [, right]) => {
      const priorityLeft = Math.min(
        ...left.map((item) => Number(item.priority || 3)),
      );
      const priorityRight = Math.min(
        ...right.map((item) => Number(item.priority || 3)),
      );
      return priorityLeft - priorityRight;
    });
    const tone = platformTone(platform);
    return (
      <Panel key={platform} className={`overflow-hidden ${tone.panel}`}>
        <button
          onClick={() =>
            setExpandedPlatforms((current) => ({
              ...current,
              [platform]: !current[platform],
            }))
          }
          className={`flex w-full items-center justify-between bg-gradient-to-r ${tone.header} p-4 text-left sm:p-5`}
        >
          <div>
            <h3 className={`text-xl font-black ${tone.title}`}>{platform}</h3>
            <p className={`mt-1 text-xs font-bold uppercase tracking-wider ${tone.accent}`}>
              {orderedGroups.length} styles ·{" "}
              {platformTasks.reduce(
                (sum, task) => sum + Number(task.quantity || 0),
                0,
              )}{" "}
              pending pieces
            </p>
          </div>
          <ChevronDown
            size={20}
            className={`transition-transform ${expandedPlatforms[platform] ? "rotate-180" : ""}`}
          />
        </button>
        {(expandedPlatforms[platform] ?? true) && (
          <div className="flex gap-4 overflow-x-auto p-4 sm:gap-5 sm:p-5">
            {orderedGroups.map(([groupKey, group]) => {
              const [productName, workType] = groupKey.split("|");
              const groupId = `${platform}|${groupKey}`;
              const opened = expandedTask === groupId;
              const pieces = group.flatMap((task) =>
                Array.from(
                  { length: Math.max(0, Number(task.quantity) || 0) },
                  (_, index) => ({ task, id: `${task.id}-${index}` }),
                ),
              );
              const urgent = group.some((task) => Number(task.priority) === 1);
              return (
                <article
                  key={groupId}
                  className={`w-[280px] shrink-0 overflow-hidden rounded-2xl border bg-[#0b0b0b] ${urgent ? "border-rose-500/70" : "border-gray-800"}`}
                >
                  <div className="relative aspect-[4/5] bg-black">
                    {getProductImage(productName, group[0]?.productId || group[0]?.product_id) ? (
                      <img
                        src={getProductImage(productName, group[0]?.productId || group[0]?.product_id)!}
                        alt={productName}
                        className="absolute inset-0 h-full w-full object-cover object-top opacity-80"
                      />
                    ) : (
                      <div className="flex h-full items-center justify-center">
                        <ImageIcon className="text-gray-700" size={42} />
                      </div>
                    )}
                    <div className="absolute left-3 top-3 flex flex-col gap-2">
                      <span
                        className={`rounded-lg px-2 py-1 text-xs font-black ${urgent ? "bg-rose-500 text-white" : "bg-black/80 text-gray-200"}`}
                      >
                        P
                        {Math.min(
                          ...group.map((task) => Number(task.priority || 3)),
                        )}{" "}
                        Priority
                      </span>
                      <span className="rounded-lg bg-[#cdfc4c] px-2 py-1 text-xs font-black text-black">
                        {workType}
                      </span>
                    </div>
                    <div className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-black p-4 pt-14">
                      <h4 className="line-clamp-2 font-black text-white">
                        {productName}
                      </h4>
                      <p className={`mt-1 text-sm font-bold ${tone.accent}`}>
                        {pieces.length} pieces
                      </p>
                    </div>
                  </div>
                  <div className="p-3">
                    {isAdmin && <div className="mb-3 space-y-2 border-b border-gray-800 pb-3">
                      {group.map(task => <div key={task.id} data-task-actions={task.id} className="flex min-w-0 items-center gap-2">
                        <div className="min-w-0 flex-1 text-xs text-gray-300"><p className="break-words font-bold">{task.size} · {task.quantity} pcs</p><p className="break-words text-gray-500">{task.orderNumber || task.order_number || "Stock production"}</p></div>
                        <button type="button" title="Edit task" aria-label={`Edit task ${task.id}`} disabled={saving} onClick={() => beginTaskEdit(task)} className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-gray-700 text-gray-300 disabled:opacity-50"><Edit2 size={15} /></button>
                        <button type="button" title="Delete task" aria-label={`Delete task ${task.id}`} disabled={saving} onClick={() => void deleteTask(task)} className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-red-900/50 text-red-300 disabled:opacity-50"><Trash2 size={15} /></button>
                      </div>)}
                    </div>}
                    {opened ? (
                      <>
                        <div className="mb-3 flex items-center justify-between">
                          <span className="text-[10px] font-bold uppercase tracking-widest text-gray-500">
                            Select pieces to start
                          </span>
                          <button
                            onClick={() => setExpandedTask("")}
                            className="text-xs font-bold text-gray-400"
                          >
                            Close
                          </button>
                        </div>
                        <div className="max-h-72 space-y-2 overflow-y-auto">
                          {pieces.map(({ task, id }) => (
                            <div
                              key={id}
                              className={`space-y-2 rounded-xl border p-3 ${selectedPieces.has(id) ? "border-[#cdfc4c] bg-[#cdfc4c]/10" : "border-gray-800 bg-black"}`}
                            >
                              <button
                                onClick={() => togglePiece(id)}
                                className="flex w-full items-center justify-between text-left"
                              >
                                <span className="font-bold">{task.size}</span>
                                <span className="text-xs text-gray-400">
                                  {task.orderNumber ||
                                    task.order_number ||
                                    "No order #"}
                                </span>
                                <span
                                  className={`grid h-5 w-5 place-items-center rounded border ${selectedPieces.has(id) ? "border-[#cdfc4c] bg-[#cdfc4c] text-black" : "border-gray-600"}`}
                                >
                                  {selectedPieces.has(id) && (
                                    <CheckCircle size={14} />
                                  )}
                                </span>
                              </button>
                              {isAdmin && <p className="text-xs text-gray-400">Tailor rate ₹{Number(task.pieceRate ?? (normalizeWorkType(task.workType) === "Both" ? 250 : 120))}/piece</p>}
                              {isAdmin && <>
                              <div className="grid grid-cols-2 gap-2">
                                <select
                                  value={task.assignee || "Any"}
                                  onChange={(event) =>
                                    void updateTaskPiece(task, {
                                      assignee: event.target.value,
                                    })
                                  }
                                  className="min-w-0 rounded-lg border border-gray-800 bg-[#111] px-2 py-1.5 text-xs"
                                >
                                  <option value="Any">Any tailor</option>
                                  {tailors.map((name) => (
                                    <option key={name}>{name}</option>
                                  ))}
                                </select>
                                <select
                                  value={task.priority || "3"}
                                  onChange={(event) =>
                                    void updateTaskPiece(task, {
                                      priority: event.target.value,
                                    })
                                  }
                                  className="rounded-lg border border-gray-800 bg-[#111] px-2 py-1.5 text-xs"
                                >
                                  <option value="1">Priority 1</option>
                                  <option value="2">Priority 2</option>
                                  <option value="3">Priority 3</option>
                                  <option value="4">Priority 4</option>
                                </select>
                              </div>
                              </>}
                            </div>
                          ))}
                        </div>
                        <button
                          disabled={
                            !pieces.some((piece) =>
                              selectedPieces.has(piece.id),
                            ) || saving
                          }
                          onClick={() => void handleStartSelected(group)}
                          className="mt-3 w-full rounded-xl bg-purple-500 py-3 font-black text-white disabled:opacity-50"
                        >
                          Start selected work
                        </button>
                      </>
                    ) : (
                      <button
                        onClick={() => setExpandedTask(groupId)}
                        className="w-full py-2 text-sm font-bold text-gray-400 hover:text-white"
                      >
                        Open style · {group.length} batches
                      </button>
                    )}
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </Panel>
    );
  };

  return (
    <div className="-mx-4 -mt-4 min-h-[calc(100vh-5rem)] bg-[#0a0a0a] px-4 pb-28 pt-5 text-white sm:-mx-6 sm:px-6 print:m-0 print:bg-white print:p-0">
      <div className="mx-auto w-full max-w-7xl space-y-6">
        <header className="flex items-center justify-between gap-3 print:hidden">
          <div>
            <h1 className="text-2xl font-black sm:text-3xl">Poshakh Sync</h1>
            <p className="mt-1 text-sm text-gray-400">
              Tailor production floor
            </p>
          </div>
          <div className="flex items-center gap-2">
            <button
              onClick={refresh}
              className="rounded-xl border border-gray-800 bg-[#111] p-2.5 text-gray-400 hover:text-white"
              title="Refresh dashboard"
            >
              <RefreshCw size={17} />
            </button>
            <span className="flex items-center gap-2 rounded-xl border border-gray-800 bg-[#111] px-3 py-2 text-xs font-bold text-gray-300">
              <User size={15} className="text-[#cdfc4c]" />
              {userName}
            </span>
          </div>
        </header>
        {!fullscreen && (
          <nav aria-label="Tailor Floor" className="overflow-x-hidden border-y border-gray-800 bg-black/95 px-1 print:hidden">
            <div className="flex w-full min-w-0 items-center justify-start gap-1 overflow-x-auto">
              {navItems.filter(item => isAdmin || ["tasks", "live", "add-batch", "production"].includes(item.id)).map(({ id, label, icon: Icon }) => (
                <button
                  key={id}
                  disabled={costingPending}
                  onClick={() => {
                    setActiveTab(id);
                    if (id !== "pay" && id !== "add-batch") setEditingEntryId("");
                  }}
                  className={`flex w-[68px] flex-none flex-col items-center gap-1 px-1 py-3 text-[9px] font-black uppercase tracking-wider sm:w-[82px] ${activeTab === id ? "text-[#cdfc4c]" : "text-gray-500 hover:text-white"}`}
                >
                  <Icon size={19} />
                  <span>{label}</span>
                </button>
              ))}
            </div>
          </nav>
        )}
        {!loading && activeTab === "tasks" && selectedTaskProduct && (
          <SelectedProductPreview
            product={selectedTaskProduct}
            label="Style being assigned"
          />
        )}
        {!loading && activeTab === "add-batch" && selectedBatchProduct && (
          <SelectedProductPreview
            product={selectedBatchProduct}
            label="Style in this batch"
          />
        )}
        {loadError && (
          <div className="flex items-start gap-3 rounded-xl border border-amber-700/50 bg-amber-950/30 p-4 text-sm text-amber-100">
            <AlertCircle className="mt-0.5 shrink-0 text-amber-400" size={18} />
            <div>
              <strong className="block">
                Tailor Floor data is unavailable.
              </strong>
              <span>
                {loadError === "fetch failed"
                  ? "The database connection was interrupted. Retrying automatically."
                  : loadError}
              </span>
            </div>
          </div>
        )}
        {message && (
          <div
            role="status"
            className="rounded-xl border border-[#cdfc4c]/30 bg-[#cdfc4c]/10 px-4 py-3 text-sm font-bold text-[#cdfc4c]"
          >
            {message}
          </div>
        )}
        {(imageMetadata.error || imageMetadata.warnings.length > 0) && <div role="status" className="rounded-xl border border-amber-900 bg-[#111] p-3 text-sm text-amber-200">
          {imageMetadata.error || `${imageMetadata.warnings.length} image-mapping notices. Existing inventory/Setup images are used where Shopify identity cannot be verified.`}
          <button type="button" onClick={() => void imageMetadata.refresh()} className="ml-3 rounded border border-amber-700 px-3 py-1">Refresh product images</button>
          {imageMetadata.warnings.length > 0 && <details className="mt-2"><summary className="cursor-pointer">Show image-mapping details</summary><ul className="mt-2 max-h-48 space-y-1 overflow-y-auto">{imageMetadata.warnings.map((warning, index) => <li key={index}>{warning}</li>)}</ul></details>}
        </div>}
        {!loading && activeTab === "production" && <TailorProductionCosting tailors={tailors} canManage={isAdmin || isManager} canReceive={isAdmin || isManager} canSeeCosts={isAdmin} initialView={costingView} onChanged={refresh} onPendingSaveChange={handleCostingPending} />}
        {!loading && ["stats", "ledger"].includes(activeTab) && <button type="button" onClick={() => { setCostingView("reports"); setActiveTab("production"); }} className="rounded-lg border border-lime-800 px-4 py-2 text-sm text-lime-300">Open independent production / fabric reports</button>}
        {loading && (
          <Panel className="p-12 text-center text-gray-400">
            <RefreshCw className="mx-auto mb-3 animate-spin text-[#cdfc4c]" />
            Loading Tailor Floor data...
          </Panel>
        )}
        {!loading &&
          !ledgerLoaded &&
          ledgerLoading &&
          ["stats", "ledger", "pay", "sign-off", "setup"].includes(
            activeTab,
          ) && (
            <Panel className="flex items-center gap-3 p-5 text-sm text-gray-300">
              <RefreshCw className="animate-spin text-[#cdfc4c]" size={17} />
              Loading ledger history and QC totals...
            </Panel>
          )}
        {!loading &&
          ledgerLoadError &&
          ["stats", "ledger", "pay", "sign-off", "setup"].includes(
            activeTab,
          ) && (
            <Panel className="flex flex-wrap items-center justify-between gap-3 border-rose-900/60 p-4 text-sm text-rose-200">
              <span>{ledgerLoadError}</span>
              <button
                onClick={refresh}
                className="rounded-lg bg-gray-800 px-3 py-2 font-bold text-white"
              >
                Retry
              </button>
            </Panel>
          )}

        {!loading && (isAdmin || isManager) && activeTab === "tasks" && (
          <Panel className="flex items-center justify-between gap-3 p-3">
            <label className="flex items-center gap-3 text-xs font-bold uppercase tracking-wider text-gray-400">
              Actioning as
              <select
                value={actioningTailor}
                onChange={(event) => setActioningTailor(event.target.value)}
                className="rounded-lg border border-gray-800 bg-black px-3 py-2 text-sm normal-case text-white"
              >
                {tailors.map((name) => (
                  <option key={name}>{name}</option>
                ))}
              </select>
            </label>
            <span className="text-xs text-gray-500">
              Unassigned work starts under this tailor.
            </span>
          </Panel>
        )}

        {!loading &&
          ledgerLoaded &&
          activeTab === "ledger" &&
          (ledgerView === "outfit" || ledgerView === "platform") && (
            <section className="space-y-3">
              <h2 className="text-lg font-black">
                {ledgerView === "outfit"
                  ? "Production by style"
                  : "Production by platform"}
              </h2>
              <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
                {sortedLedgerAggregates.map(([label, summary]) => (
                  <Panel
                    key={label}
                    className="flex items-center justify-between gap-4 p-4"
                  >
                    <div className="min-w-0">
                      <p className="truncate font-black">{label}</p>
                      {ledgerView === "outfit" && (
                        <p className="mt-1 text-xs text-gray-400">
                          {Object.entries(summary.sizes)
                            .map(([size, quantity]) => `${size}:${quantity}`)
                            .join(", ")}
                        </p>
                      )}
                      <p className="mt-1 text-xs text-gray-500">Labor cost</p>
                      <p className="font-black text-[#cdfc4c]">
                        ₹{summary.value.toLocaleString()}
                      </p>
                    </div>
                    <div className="rounded-xl bg-black px-4 py-3 text-center">
                      <p className="text-2xl font-black">{summary.pieces}</p>
                      <p className="text-[9px] font-bold uppercase text-gray-500">
                        Pieces
                      </p>
                    </div>
                  </Panel>
                ))}
                {!sortedLedgerAggregates.length && (
                  <Panel className="p-8 text-center text-sm text-gray-500">
                    No production data in this date range.
                  </Panel>
                )}
              </div>
            </section>
          )}


        {!loading && activeTab === "tasks" && (
          <section className="space-y-5">
            <div className="flex flex-col justify-between gap-4 sm:flex-row sm:items-end">
              <SectionTitle
                icon={ListTodo}
                title="Priority Tasks"
                subtitle="Urgent work grouped by sales channel."
              />
              <div className="grid grid-cols-2 gap-2 sm:flex">
                <label className="relative col-span-2 sm:col-span-1">
                  <Search
                    size={15}
                    className="absolute left-3 top-3 text-gray-500"
                  />
                  <input
                    value={taskSearch}
                    onChange={(event) => setTaskSearch(event.target.value)}
                    placeholder="Search styles..."
                    className="w-full rounded-xl border border-gray-800 bg-[#111] py-2.5 pl-9 pr-3 text-sm outline-none focus:border-[#cdfc4c] sm:w-48"
                  />
                </label>
                <select
                  value={taskPlatformFilter}
                  onChange={(event) =>
                    setTaskPlatformFilter(event.target.value)
                  }
                  className="rounded-xl border border-gray-800 bg-[#111] px-3 py-2.5 text-xs"
                >
                  <option>All</option>
                  {PLATFORMS.map((platform) => (
                    <option key={platform}>{platform}</option>
                  ))}
                </select>
                <select
                  value={taskFilter}
                  onChange={(event) => setTaskFilter(event.target.value)}
                  className="rounded-xl border border-gray-800 bg-[#111] px-3 py-2.5 text-xs"
                >
                  <option>All</option>
                  <option>Urgent</option>
                  <option>Mine</option>
                </select>
                <select
                  value={taskSort}
                  onChange={(event) => setTaskSort(event.target.value)}
                  className="rounded-xl border border-gray-800 bg-[#111] px-3 py-2.5 text-xs"
                >
                  <option>Priority</option>
                  <option>Outfit</option>
                  <option>Date</option>
                </select>
              </div>
            </div>
            {isAdmin && <TailorOrderShortages onCreated={() => setRefreshTick(value => value + 1)} />}
            {isAdmin && approvalTasks.length > 0 && <div className="space-y-3 border-b border-gray-800 pb-5">
              <h3 className="flex items-center gap-2 text-sm font-bold"><Clock size={16} className="text-amber-300" />Shopify · Awaiting Approval</h3>
              {approvalTasks.map(task => {
                const editing = productCorrection?.taskId === task.id;
                const selectedProduct = editing ? catalogFromInventory.find(item => item.name === productCorrection.product) : undefined;
                return <div key={task.id} className="flex flex-col gap-3 border-b border-gray-800 py-3 sm:flex-row sm:items-center sm:justify-between">
                  <TailorProductImage name={task.product || "Shopify product"} image={resolveTailorProductImage(imageMetadata, { productId: task.productId, sku: task.sku, shopifyVariantId: task.shopifyVariantId, imageUrl: task.imageUrl })} fallback={getProductImage(task.product, task.productId)} className="h-24 w-20" />
                  <div className="min-w-0 flex-1"><p className="break-words text-sm font-bold">Shopify · {task.orderNumber}</p><p className="break-words text-sm text-gray-300">{task.product} · {task.size} · {task.quantity} pcs</p><p className="text-xs text-amber-300">Stock shortage</p>
                    {editing && <fieldset disabled={saving} className="mt-3 flex min-w-0 items-center gap-2 sm:max-w-xl">
                      <legend className="sr-only">Product for Shopify order {task.orderNumber}</legend>
                      <StylePicker products={products.filter(item => item.id)} value={productCorrection.product} onChange={product => setProductCorrection({ taskId: task.id, product })} className="flex-1" />
                      <button type="button" title="Save product" aria-label="Save product" disabled={saving || !selectedProduct?.id || selectedProduct.id === task.productId} onClick={() => void correctShopifyTaskProduct(task)} className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-[#cdfc4c] text-black disabled:opacity-40"><Save size={18} /></button>
                      <button type="button" title="Cancel product change" aria-label="Cancel product change" disabled={saving} onClick={() => setProductCorrection(null)} className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg border border-gray-700 text-gray-300"><X size={18} /></button>
                    </fieldset>}
                  </div>
                  <div className="flex shrink-0 items-center gap-2 self-end sm:self-auto">
                    <button type="button" title="Edit task" aria-label={`Edit task ${task.id}`} disabled={saving} onClick={() => beginTaskEdit(task)} className="flex h-9 w-9 items-center justify-center rounded-lg border border-gray-700 text-gray-300 disabled:opacity-50"><Settings size={16} /></button>
                    <button type="button" title="Delete task" aria-label={`Delete task ${task.id}`} disabled={saving || editing} onClick={() => void deleteTask(task)} className="flex h-9 w-9 items-center justify-center rounded-lg border border-red-900/50 text-red-300 disabled:opacity-50"><Trash2 size={16} /></button>
                    {!editing && <button type="button" title="Change product" aria-label={`Change product for Shopify order ${task.orderNumber} ${task.size}`} disabled={saving} onClick={() => setProductCorrection({ taskId: task.id, product: catalogFromInventory.find(item => item.id === task.productId)?.name || task.product || "" })} className="flex h-9 w-9 items-center justify-center rounded-lg border border-gray-700 text-gray-300 disabled:opacity-50"><Edit2 size={16} /></button>}
                    <button type="button" disabled={saving || editing} aria-label={`Approve Shopify order ${task.orderNumber} ${task.product} ${task.size}`} onClick={() => void approveShopifyTask(task)} className="flex shrink-0 items-center gap-2 rounded-lg bg-[#cdfc4c] px-3 py-2 text-xs font-bold text-black disabled:opacity-50"><CheckCircle size={16} />Approve</button>
                  </div>
                </div>;
              })}
            </div>}
            {isAdmin && <Panel className="p-4 sm:p-5">
              <h3 className="mb-3 flex items-center gap-2 text-sm font-black">
                <ShoppingBag size={16} className="text-rose-400" />
                {editingTask ? "Edit task" : "Assign urgent task"}
              </h3>
              <form
                ref={taskEditor}
                aria-label={editingTask ? "Edit task" : "Assign urgent task"}
                onSubmit={handleAssignTask}
                className="grid grid-cols-2 gap-2 md:grid-cols-4 xl:grid-cols-9"
              >
                <fieldset disabled={saving || linkedTaskEdit} className="col-span-2 min-w-0 border-0 p-0 md:col-span-2">
                <StylePicker
                  products={editingTask ? catalogFromInventory.filter(item => item.id) : products}
                  value={taskForm.product}
                  onChange={(product) => setTaskForm((current) => ({ ...current, product }))}
                />
                </fieldset>
                <select
                  aria-label="Work type"
                  disabled={saving || linkedTaskEdit}
                  value={taskForm.workType}
                  onChange={(event) =>
                    setTaskForm((current) => ({
                      ...current,
                      workType: event.target.value as WorkType,
                      pieceRate: event.target.value === "Both" ? 250 : 120,
                    }))
                  }
                  className="rounded-lg border border-gray-800 bg-black px-2 py-2.5 text-xs"
                >
                  {WORK_TYPES.map((type) => (
                    <option key={type}>{type}</option>
                  ))}
                </select>
                <select
                  aria-label="Task platform"
                  disabled={saving || linkedTaskEdit}
                  value={taskForm.platform}
                  onChange={(event) =>
                    setTaskForm((current) => ({
                      ...current,
                      platform: event.target.value,
                    }))
                  }
                  className="rounded-lg border border-gray-800 bg-black px-2 py-2.5 text-xs"
                >
                  {PLATFORMS.map((platform) => (
                    <option key={platform}>{platform}</option>
                  ))}
                </select>
                <label className="min-w-0 text-xs text-gray-400">
                  Tailor rate per piece (₹)
                  <input
                    aria-label="Task tailor rate per piece"
                    type="number"
                    min="0"
                    step="0.01"
                    required
                    disabled={saving || linkedTaskEdit}
                    value={Number.isNaN(taskForm.pieceRate) ? "" : taskForm.pieceRate}
                    onChange={(event) =>
                      setTaskForm((current) => ({
                        ...current,
                        pieceRate: event.target.valueAsNumber,
                      }))
                    }
                    className="mt-1 w-full rounded-lg border border-gray-800 bg-black px-3 py-2.5 text-xs text-white"
                  />
                </label>
                <input
                  aria-label="Task order number"
                  disabled={saving || linkedTaskEdit}
                  value={taskForm.orderNumber}
                  onChange={(event) =>
                    setTaskForm((current) => ({
                      ...current,
                      orderNumber: event.target.value,
                    }))
                  }
                  placeholder="Order #"
                  className="min-w-0 rounded-lg border border-gray-800 bg-black px-3 py-2.5 text-xs"
                />
                <select
                  aria-label="Task size"
                  disabled={saving || linkedTaskEdit}
                  value={taskForm.size}
                  onChange={(event) =>
                    setTaskForm((current) => ({
                      ...current,
                      size: event.target.value as Size,
                    }))
                  }
                  className="rounded-lg border border-gray-800 bg-black px-2 py-2.5 text-xs"
                >
                  {SIZES.map((size) => (
                    <option key={size}>{size}</option>
                  ))}
                </select>
                <select
                  aria-label="Task assignee"
                  disabled={saving}
                  value={taskForm.assignee}
                  onChange={(event) =>
                    setTaskForm((current) => ({
                      ...current,
                      assignee: event.target.value,
                    }))
                  }
                  className="rounded-lg border border-gray-800 bg-black px-2 py-2.5 text-xs"
                >
                  <option>Any</option>
                  {tailors.map((name) => (
                    <option key={name}>{name}</option>
                  ))}
                </select>
                <select
                  aria-label="Task priority"
                  disabled={saving}
                  value={taskForm.priority}
                  onChange={(event) =>
                    setTaskForm((current) => ({
                      ...current,
                      priority: event.target.value,
                    }))
                  }
                  className="rounded-lg border border-gray-800 bg-black px-2 py-2.5 text-xs"
                >
                  <option value="1">Priority 1</option>
                  <option value="2">Priority 2</option>
                  <option value="3">Priority 3</option>
                  <option value="4">Priority 4</option>
                </select>
                <div className="col-span-1 flex gap-2">
                  <input
                    type="number"
                    disabled={saving || linkedTaskEdit}
                    min="1"
                    value={taskForm.quantity}
                    onChange={(event) =>
                      setTaskForm((current) => ({
                        ...current,
                        quantity: Math.max(1, Number(event.target.value) || 1),
                      }))
                    }
                    className="w-full rounded-lg border border-gray-800 bg-black px-2 py-2.5 text-xs"
                    aria-label="Quantity"
                  />
                  <button
                    disabled={saving}
                    title={editingTask ? "Save task" : "Add task"}
                    aria-label={editingTask ? "Save task" : "Add task"}
                    className="flex h-10 shrink-0 items-center justify-center gap-1 rounded-lg bg-[#cdfc4c] px-3 text-sm font-black text-black disabled:opacity-50"
                  >
                    {editingTask ? <Save size={17} /> : "Add"}
                  </button>
                  {editingTask && <button type="button" title="Cancel task edit" aria-label="Cancel task edit" disabled={saving} onClick={cancelTaskEdit} className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg border border-gray-700 text-gray-300"><X size={17} /></button>}
                </div>
              </form>
              <p className="mt-3 text-xs text-gray-400">Set the tailor rate before starting Live. Use the task&apos;s Edit action to change an existing queued task. The rate is locked once work starts; linked order/cutting task rates are managed by their source.</p>
            </Panel>}
            {Object.keys(taskGroups).length ? (
              <div className="space-y-4">
                {Object.entries(taskGroups).map(([platform, platformTasks]) =>
                  renderTaskGroup(platform, platformTasks),
                )}
              </div>
            ) : (
              <Panel className="p-12 text-center">
                <CheckCircle
                  className="mx-auto mb-3 text-green-500"
                  size={36}
                />
                <p className="font-bold text-gray-300">Queue is empty</p>
                <p className="mt-1 text-sm text-gray-500">
                  No pending tasks match these filters.
                </p>
              </Panel>
            )}
          </section>
        )}

        {!loading && activeTab === "live" && (
          <section className="space-y-5">
            <div className="flex flex-col justify-between gap-4 sm:flex-row sm:items-center">
              <SectionTitle
                icon={Activity}
                title="Live Floor"
                subtitle="Select completed pieces and submit them for QC."
              />
              <div className="flex flex-wrap gap-2">
                <div role="group" aria-label="Live view" className="flex rounded-lg border border-gray-800 bg-[#111] p-1">
                  {(["grid", "carousel"] as const).map(view => (
                    <button key={view} aria-label={`${view === "grid" ? "Grid" : "Carousel"} view`} aria-pressed={liveView === view} title={`${view === "grid" ? "Grid" : "Carousel"} view`} onClick={() => { setLiveView(view); localStorage.setItem("poshakh-live-view", view); }} className={`rounded-md p-2 ${liveView === view ? "bg-[#cdfc4c] text-black" : "text-gray-400"}`}>
                      {view === "grid" ? <LayoutGrid size={18} /> : <GalleryHorizontal size={18} />}
                    </button>
                  ))}
                </div>
                <select
                  value={liveTailorFilter}
                  aria-label="Live tailor"
                  onChange={(event) => setLiveTailorFilter(event.target.value)}
                  className="rounded-xl border border-gray-800 bg-[#111] px-3 py-2 text-sm"
                >
                  <option>All</option>
                  {tailors.map((name) => (
                    <option key={name}>{name}</option>
                  ))}
                </select>
                <button
                  onClick={() => {
                    if (!document.fullscreenElement)
                      void document.documentElement.requestFullscreen?.();
                    else void document.exitFullscreen?.();
                    setFullscreen((value) => !value);
                  }}
                  className="rounded-xl border border-gray-800 bg-[#111] p-2.5 text-gray-300"
                  title={fullscreen ? "Exit full screen" : "Full screen"}
                >
                  {fullscreen ? <Minimize size={17} /> : <Maximize size={17} />}
                </button>
              </div>
            </div>
            {!Object.keys(liveGroups).length ? (
              <Panel className="p-12 text-center">
                <Scissors className="mx-auto mb-3 text-gray-500" size={38} />
                <p className="font-bold text-gray-300">
                  The floor is quiet right now.
                </p>
                <p className="mt-1 text-sm text-gray-500">
                  Start pieces from the Tasks queue to see active work.
                </p>
              </Panel>
            ) : (
              Object.entries(liveGroups).map(([tailor, pieces]) => {
                const chosen = pieces.filter((task) =>
                  selectedPieces.has(task.subId),
                );
                const requiresAllPhotos = chosen.some(
                  (task) => task.workType !== "Cut",
                );
                return (
                  <Panel key={tailor} className="overflow-hidden">
                    <div className="flex items-center justify-between border-b border-gray-800 p-4">
                      <div>
                        <h3 className="text-xl font-black">{tailor}</h3>
                        <p className="text-xs font-bold uppercase tracking-wider text-purple-300">
                          {pieces.length} active pieces
                        </p>
                      </div>
                      <div className="flex items-center gap-2">
                      {liveView === "carousel" && <>
                        <button title={`Previous pieces for ${tailor}`} aria-label={`Previous pieces for ${tailor}`} onClick={() => liveCarousels.current.get(tailor)?.scrollBy({ left: -300, behavior: "smooth" })} className="rounded-lg border border-gray-700 p-2"><ChevronLeft size={18} /></button>
                        <button title={`Next pieces for ${tailor}`} aria-label={`Next pieces for ${tailor}`} onClick={() => liveCarousels.current.get(tailor)?.scrollBy({ left: 300, behavior: "smooth" })} className="rounded-lg border border-gray-700 p-2"><ChevronRight size={18} /></button>
                      </>}
                      <button disabled={!chosen.length || saving} aria-label={`Review ${tailor} QC submission`} onClick={() => openLiveQc(tailor)} className="rounded-lg bg-purple-900/30 px-3 py-2 text-sm font-bold text-purple-300 disabled:cursor-default">
                        {chosen.length} selected
                      </button>
                      </div>
                    </div>
                    <div ref={element => { if (element) liveCarousels.current.set(tailor, element); else liveCarousels.current.delete(tailor); }} aria-label={`${tailor} live pieces`} className={liveView === "grid" ? "grid gap-3 p-4 sm:grid-cols-2 lg:grid-cols-3" : "flex snap-x snap-mandatory gap-3 overflow-x-auto p-4"}>
                      {pieces.map((task, pieceIndex) => (
                        <article
                          key={task.subId}
                          data-live-task={task.id}
                          data-live-piece={task.subId}
                          className={`relative overflow-hidden rounded-lg border text-left ${liveView === "carousel" ? "w-[min(78vw,280px)] shrink-0 snap-start" : "min-w-0"} ${selectedPieces.has(task.subId) ? "border-[#cdfc4c] ring-2 ring-[#cdfc4c]/30" : "border-gray-800"} ${draggedLiveTask === task.id ? "opacity-50" : ""}`}
                        >
                          <button aria-label={`Select piece ${pieceIndex + 1}, ${task.product || task.product_name} size ${task.size}, order ${task.orderNumber || task.order_number || "stock"}`} aria-pressed={selectedPieces.has(task.subId)} onClick={() => { togglePiece(task.subId); openLiveQc(tailor); }} className="relative block aspect-[4/5] w-full bg-black text-left">
                            {getProductImage(
                              task.product || task.product_name,
                              task.productId || task.product_id,
                            ) ? (
                              <img
                                src={
                                  getProductImage(
                                    task.product || task.product_name,
                                    task.productId || task.product_id,
                                  )!
                                }
                                alt={task.product}
                                className="absolute inset-0 h-full w-full object-cover object-top opacity-70"
                              />
                            ) : (
                              <div className="absolute inset-0 grid place-items-center">
                                <ImageIcon
                                  className="text-gray-700"
                                  size={44}
                                />
                              </div>
                            )}
                            <div className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-black p-4 pt-20">
                              <span className="inline-block rounded-lg bg-[#cdfc4c] px-3 py-1 text-lg font-black text-black">
                                SIZE {task.size}
                              </span>
                              <p className="mt-3 text-xl font-black">
                                {formatProductName(
                                  task.product || task.product_name,
                                )}
                              </p>
                              <p className="mt-1 text-xs text-gray-300">
                                {task.platform || PLATFORMS[0]}
                              </p>
                              <p className="mt-1 break-words text-sm font-bold text-white">Order {task.orderNumber || task.order_number || "Stock production"}</p>
                              <p className="mt-2 flex items-center gap-1 font-mono text-sm text-[#cdfc4c]" title={task.startedAt ? `Started ${new Date(task.startedAt).toLocaleString()}` : "Start time not recorded"}>
                                <Clock size={12} />
                                <span data-live-timer={task.subId}>{elapsedProductionTime(task.startedAt, liveClock)}</span>
                              </p>
                            </div>
                            <span data-live-sequence={pieceIndex + 1} className="pointer-events-none absolute left-3 top-3 grid h-12 min-w-12 place-items-center rounded-lg bg-[#cdfc4c] px-2 font-mono text-xl font-black tabular-nums text-black shadow-lg">
                              {pieceIndex + 1}
                            </span>
                            <span className="absolute right-3 top-3 grid h-7 w-7 place-items-center rounded-full border border-white/60 bg-black/60">
                              {selectedPieces.has(task.subId) && (
                                <CheckCircle
                                  className="text-[#cdfc4c]"
                                  size={20}
                                />
                              )}
                            </span>
                          </button>
                          <div className="flex items-center justify-between gap-2 bg-[#111] px-3 py-2 text-xs text-gray-400">
                            {isAdmin && <button disabled={saving} aria-label={`Reorder priority ${task.subId}`} title="Reorder task priority; arrow keys move up or down" className="touch-none cursor-grab p-1.5 text-gray-300 active:cursor-grabbing disabled:opacity-40"
                              onPointerDown={event => { if (saving || event.button !== 0) return; event.preventDefault(); event.currentTarget.setPointerCapture(event.pointerId); setDraggedLiveTask(task.id); }}
                              onPointerMove={event => { if (!event.currentTarget.hasPointerCapture(event.pointerId) || liveView !== "carousel") return; const carousel = liveCarousels.current.get(tailor); if (!carousel) return; const bounds = carousel.getBoundingClientRect(); if (event.clientX > bounds.right - 40) carousel.scrollBy({ left: 20 }); else if (event.clientX < bounds.left + 40) carousel.scrollBy({ left: -20 }); }}
                              onPointerUp={event => { if (!event.currentTarget.hasPointerCapture(event.pointerId)) return; const target = document.elementFromPoint(event.clientX, event.clientY)?.closest<HTMLElement>("[data-live-task]")?.dataset.liveTask; event.currentTarget.releasePointerCapture(event.pointerId); setDraggedLiveTask(""); if (target) void reorderLive(tailor, task.id, target); }}
                              onPointerCancel={() => setDraggedLiveTask("")}
                              onLostPointerCapture={() => setDraggedLiveTask("")}
                              onKeyDown={event => { const ids = Array.from(new Set(pieces.map(piece => piece.id))); const position = ids.indexOf(task.id); const target = event.key === "ArrowUp" || event.key === "ArrowLeft" ? ids[position - 1] : event.key === "ArrowDown" || event.key === "ArrowRight" ? ids[position + 1] : undefined; if (target) { event.preventDefault(); void reorderLive(tailor, task.id, target); } }}
                            ><GripVertical size={17} /></button>}
                            <span>Priority {Array.from(new Set(pieces.map(piece => piece.id))).indexOf(task.id) + 1}</span>
                            <span>{task.workType || "Both"}</span>
                            {!task.liveStartRequestId && <button
                              aria-label={`Return ${task.subId} to queue`}
                              onClick={() => {
                                void handleDropPiece(task);
                              }}
                              className="rounded-md p-1.5 text-gray-500 hover:bg-rose-950 hover:text-rose-400"
                              title="Return to queue"
                            >
                              <Trash2 size={15} />
                            </button>}
                            {Boolean(task.liveStartRequestId) && isAdmin && <button
                              disabled={saving}
                              aria-label={`Undo Live start ${task.subId}`}
                              onClick={() => void undoLiveStart(task)}
                              className="rounded-md p-1.5 text-gray-500 hover:bg-amber-950 hover:text-amber-300 disabled:opacity-40"
                              title="Undo Live start (record unused fabric)"
                            >
                              <Undo2 size={15} />
                            </button>}
                          </div>
                        </article>
                      ))}
                    </div>
                    {chosen.length > 0 && (
                      <QCSubmissionDialog open={qcTailor === tailor} busy={saving} onClose={() => setQcTailor(null)} message={message} onToggle={togglePiece}
                        pieces={pieces.map(task => ({ id: task.subId, product: formatProductName(task.product || task.product_name), size: task.size, platform: task.platform || PLATFORMS[0], orderNumber: task.orderNumber || task.order_number, image: getProductImage(task.product || task.product_name, task.productId || task.product_id), selected: selectedPieces.has(task.subId) }))}>
                        <PhotoFields
                          photos={livePhotos}
                          onChange={handlePhotoChange(setLivePhotos)}
                          workType={requiresAllPhotos ? "Both" : "Cut"}
                          cameraOnly
                        />
                        <button
                          disabled={saving}
                          onClick={() => void handleSubmitLive(tailor)}
                          className="w-full rounded-xl bg-[#cdfc4c] py-3 font-black text-black disabled:opacity-50"
                        >
                          {saving
                            ? "Submitting..."
                            : `Submit ${chosen.length} ${chosen.length === 1 ? "piece" : "pieces"} for QC`}
                        </button>
                      </QCSubmissionDialog>
                    )}
                  </Panel>
                );
              })
            )}
          </section>
        )}

        {!loading && !isAdmin && activeTab === "add-batch" && <TailorFloorStaff inventoryItems={inventoryItems} userProfile={userProfile} onPendingSaveChange={onPendingSaveChange} initialTab="add-batch" embedded />}
        {!loading && isAdmin && activeTab === "add-batch" && (
          <section className="mx-auto w-full max-w-3xl space-y-5">
            <SectionTitle
              icon={Shirt}
              title={
                editingEntryId ? "Edit Production Log" : "Log Stitched Batch"
              }
              subtitle="Record production by tailor, style, platform, and size."
            />
            <Panel className="p-4 sm:p-6">
              <form onSubmit={handleBatchSubmit} className="space-y-5">
                <fieldset disabled={Boolean(editingEntryId && hasLockedProductionDetails(entries.find((entry) => entry.id === editingEntryId)))} className="space-y-5 disabled:opacity-60">
                <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                  <label className="space-y-1 text-xs font-bold uppercase text-gray-500">
                    Tailor
                    <select
                      required
                      value={batchForm.tailor}
                      onChange={(event) =>
                        setBatchForm((current) => ({
                          ...current,
                          tailor: event.target.value,
                        }))
                      }
                      className="mt-1 w-full rounded-lg border border-gray-800 bg-black px-3 py-3 text-sm font-normal text-white"
                    >
                      <option value="">Select tailor</option>
                      {tailors.map((name) => (
                        <option key={name}>{name}</option>
                      ))}
                    </select>
                  </label>
                  <label className="space-y-1 text-xs font-bold uppercase text-gray-500">
                    Platform
                    <select
                      value={batchForm.platform}
                      onChange={(event) =>
                        setBatchForm((current) => ({
                          ...current,
                          platform: event.target.value,
                        }))
                      }
                      className="mt-1 w-full rounded-lg border border-gray-800 bg-black px-3 py-3 text-sm font-normal text-white"
                    >
                      {PLATFORMS.map((platform) => (
                        <option key={platform}>{platform}</option>
                      ))}
                    </select>
                  </label>
                  <label className="space-y-1 text-xs font-bold uppercase text-gray-500">
                    Order #
                    <input
                      value={batchForm.orderNumber}
                      onChange={(event) =>
                        setBatchForm((current) => ({
                          ...current,
                          orderNumber: event.target.value,
                        }))
                      }
                      className="mt-1 w-full rounded-lg border border-gray-800 bg-black px-3 py-3 text-sm font-normal text-white"
                      placeholder="Optional"
                    />
                  </label>
                  <label className="space-y-1 text-xs font-bold uppercase text-gray-500">
                    Date
                    <input
                      type="date"
                      value={batchForm.date}
                      onChange={(event) =>
                        setBatchForm((current) => ({
                          ...current,
                          date: event.target.value,
                        }))
                      }
                      className="mt-1 w-full rounded-lg border border-gray-800 bg-black px-3 py-3 text-sm font-normal text-white"
                    />
                  </label>
                </div>
                <label className="block space-y-1 text-xs font-bold uppercase text-gray-500">
                  Work performed
                  <select
                    value={batchForm.workType}
                    onChange={(event) =>
                      setBatchForm((current) => ({
                        ...current,
                        workType: event.target.value as WorkType,
                        pieceRate: event.target.value === "Both" ? 250 : 120,
                      }))
                    }
                    className="mt-1 w-full rounded-lg border border-gray-800 bg-black px-3 py-3 text-sm font-normal text-white"
                  >
                    {WORK_TYPES.map((type) => (
                      <option key={type} value={type}>
                        {type === "Both"
                          ? "Cutting & stitching"
                          : type === "Cut"
                            ? "Cutting only"
                            : "Stitching only"}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="block space-y-1 text-xs font-bold uppercase text-gray-500">
                  Style / product
                  <StylePicker
                    products={products}
                    value={batchForm.product}
                    onChange={(product) => setBatchForm((current) => ({ ...current, product }))}
                    className="mt-1 font-normal normal-case"
                  />
                </label>
                <div>
                  <p className="mb-2 text-center text-xs font-bold uppercase tracking-widest text-gray-500">
                    Quantities by size
                  </p>
                  <div className="grid grid-cols-4 gap-2 sm:grid-cols-7">
                    {SIZES.map((size) => (
                      <label
                        key={size}
                        className="text-center text-[10px] font-bold text-gray-500"
                      >
                        {size}
                        <input
                          type="number"
                          min="0"
                          value={batchForm.sizes[size] || ""}
                          onChange={(event) =>
                            setBatchForm((current) => ({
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
                          className="mt-1 w-full rounded-lg border border-gray-800 bg-black px-1 py-3 text-center text-base text-white"
                        />
                      </label>
                    ))}
                  </div>
                </div>
                {!editingEntryId && <p className="text-sm text-gray-400">No fabric deduction here. After photos and final QC approval, accepted finished pieces are recorded in stock. BR/FC entries are reference-only Tailoring stock.</p>}
                <div className="flex items-end justify-between border-t border-gray-800 pt-4">
                  <label className="text-xs font-bold uppercase text-gray-500">
                    Rate per piece
                    <div className="mt-1 flex items-center rounded-lg border border-gray-800 bg-black px-3">
                      <IndianRupee size={15} className="text-gray-500" />
                      <input
                        type="number"
                        min="0"
                        step="0.01"
                        required
                        value={batchForm.pieceRate}
                        onChange={(event) =>
                          setBatchForm((current) => ({
                            ...current,
                            pieceRate: Math.max(
                              0,
                              Number(event.target.value) || 0,
                            ),
                          }))
                        }
                        className="w-24 bg-transparent py-2 text-sm text-white outline-none"
                      />
                    </div>
                  </label>
                  <div className="text-right">
                    <p className="text-[10px] font-bold uppercase tracking-widest text-gray-500">
                      Batch value
                    </p>
                    <p className="text-2xl font-black">
                      ₹
                      {Object.values(batchForm.sizes).reduce(
                        (sum, count) => sum + count,
                        0,
                      ) * batchForm.pieceRate}
                    </p>
                  </div>
                </div>
                </fieldset>
                {editingEntryId && hasLockedProductionDetails(entries.find(entry => entry.id === editingEntryId)) && entries.find(entry => entry.id === editingEntryId)?.taskStockWorkflow === 2 && (
                  <label className="block text-sm text-gray-400">
                    Correct tailor rate per piece (₹)
                    <input
                      aria-label="Correct tailor rate per piece"
                      type="number"
                      required
                      min="0"
                      step="0.01"
                      value={batchForm.pieceRate}
                      onChange={event => setBatchForm(current => ({ ...current, pieceRate: event.target.valueAsNumber }))}
                      className="mt-2 w-full rounded-lg border border-gray-800 bg-black px-3 py-3 text-white"
                    />
                    <span className="mt-2 block text-xs">Payment corrections are audited. Product, sizes, quantity and destination stay locked; no stock changes.</span>
                  </label>
                )}
                <PhotoFields
                  photos={batchPhotos}
                  onChange={handlePhotoChange(setBatchPhotos)}
                  workType={batchForm.workType}
                />
                <button
                  disabled={saving}
                  className="w-full rounded-xl bg-[#cdfc4c] py-4 text-lg font-black text-black disabled:opacity-50"
                >
                  {saving
                    ? "Saving..."
                    : editingEntryId
                      ? "Update batch log"
                      : "Submit batch for QC review"}
                </button>
              </form>
            </Panel>
          </section>
        )}

        {!loading && ledgerLoaded && activeTab === "stats" && (
          <section className="space-y-5">
            <div className="flex flex-col justify-between gap-3 sm:flex-row sm:items-end">
              <SectionTitle
                icon={BarChart3}
                title="Factory Analytics"
                subtitle="Output, quality, and team performance."
              />
              <select
                value={statsPeriod}
                onChange={(event) => setStatsPeriod(event.target.value)}
                className="rounded-xl border border-gray-800 bg-[#111] px-3 py-2.5 text-sm"
              >
                <option value="7days">Last 7 days</option>
                <option value="30days">Last 30 days</option>
                <option value="thisMonth">This month</option>
                <option value="lastMonth">Last month</option>
                <option value="all">All time</option>
              </select>
            </div>
            <div className="grid gap-3 sm:grid-cols-3">
              <Panel className="min-w-0 overflow-hidden p-5">
                <p className="text-xs font-bold uppercase tracking-widest text-gray-500">
                  Factory output
                </p>
                <p className="mt-2 break-all text-3xl font-black sm:text-4xl">
                  {statPieces.toLocaleString()}
                </p>
                <p className="mt-1 text-sm font-bold text-[#cdfc4c]">
                  Approved pieces
                </p>
              </Panel>
              <Panel className="min-w-0 overflow-hidden p-5">
                <p className="text-xs font-bold uppercase tracking-widest text-gray-500">
                  Production value
                </p>
                <p className="mt-2 break-all text-3xl font-black sm:text-4xl">
                  ₹
                  {statApproved
                    .reduce((sum, entry) => sum + Number(entry.amount || 0), 0)
                    .toLocaleString()}
                </p>
                <p className="mt-1 text-sm text-purple-300">
                  Labor cost generated
                </p>
              </Panel>
              <Panel className="min-w-0 overflow-hidden p-5">
                <p className="text-xs font-bold uppercase tracking-widest text-gray-500">
                  Quality control
                </p>
                <p
                  className={`mt-2 text-4xl font-black ${Number(rejectRate) > 5 ? "text-rose-400" : ""}`}
                >
                  {rejectRate}%
                </p>
                <p className="mt-1 text-sm text-gray-400">Rejection rate</p>
              </Panel>
            </div>
            <div className="grid min-w-0 gap-4 lg:grid-cols-2">
              <Panel className="min-w-0 overflow-hidden p-5">
                <h3 className="mb-4 font-black">Top 5 trending styles</h3>
                {topProducts.length ? (
                  topProducts.map(([name, count], index) => (
                    <div key={name} className="mb-4 flex items-center gap-3">
                      <span className="w-5 text-sm font-black text-gray-500">
                        {index + 1}
                      </span>
                      {getProductImage(name) ? (
                        <img
                          src={getProductImage(name)!}
                          alt=""
                          className="h-10 w-10 rounded-lg object-cover"
                        />
                      ) : (
                        <Shirt className="text-gray-600" />
                      )}
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-sm font-bold">{name}</p>
                        <p className="text-xs text-gray-500">{count} pieces</p>
                        <div className="mt-1 h-1.5 rounded bg-gray-800">
                          <div
                            className="h-full rounded bg-[#cdfc4c]"
                            style={{
                              width: `${Math.max(5, (count / (topProducts[0][1] || 1)) * 100)}%`,
                            }}
                          />
                        </div>
                      </div>
                    </div>
                  ))
                ) : (
                  <p className="text-sm text-gray-500">
                    No production data in this period.
                  </p>
                )}
              </Panel>
              <div className="min-w-0 space-y-4">
                <Panel className="min-w-0 overflow-hidden p-5">
                  <h3 className="mb-4 font-black">Platform distribution</h3>
                  {Object.entries(platformStats).length ? (
                    Object.entries(platformStats).map(([platform, count]) => (
                      <div key={platform} className="mb-3 min-w-0">
                        <div className="flex min-w-0 flex-wrap justify-between gap-x-2 gap-y-1 text-sm">
                          <span className="min-w-0 break-words">{platform}</span>
                          <strong className="shrink-0">{count} pcs</strong>
                        </div>
                        <div className="mt-1 h-2 rounded bg-gray-800">
                          <div
                            className="h-full rounded bg-sky-500"
                            style={{
                              width: `${Math.max(5, (count / Math.max(...Object.values(platformStats))) * 100)}%`,
                            }}
                          />
                        </div>
                      </div>
                    ))
                  ) : (
                    <p className="text-sm text-gray-500">No data.</p>
                  )}
                </Panel>
                <Panel className="min-w-0 overflow-hidden p-5">
                  <h3 className="mb-4 font-black">Tailor leaderboard</h3>
                  {tailorStats.map((item, index) => (
                    <div
                      key={item.name}
                      className="mb-3 flex min-w-0 flex-wrap items-center justify-between gap-2 border-b border-gray-800 pb-2 last:border-0"
                    >
                      <span className="min-w-0 break-words font-bold">
                        {index + 1}. {item.name}
                      </span>
                      <span className="shrink-0 break-words text-right text-xs font-black text-[#cdfc4c] sm:text-sm">
                        {item.pieces} pcs · ₹{item.value.toLocaleString()}
                      </span>
                    </div>
                  ))}
                </Panel>
              </div>
            </div>
          </section>
        )}

        {!loading && ledgerLoaded && activeTab === "ledger" && (
          <section className="space-y-5">
            <div className="flex flex-col justify-between gap-3 sm:flex-row sm:items-end">
              <SectionTitle
                icon={Wallet}
                title="Financial Ledger"
                subtitle="Production earnings, QC, and tailor balances."
              />
              <div className="grid grid-cols-2 gap-2">
                <select
                  value={ledgerTailor}
                  onChange={(event) => setLedgerTailor(event.target.value)}
                  className="rounded-lg border border-gray-800 bg-[#111] px-3 py-2 text-sm"
                >
                  <option>All</option>
                  {tailors.map((name) => (
                    <option key={name}>{name}</option>
                  ))}
                </select>
                <select
                  value={ledgerView}
                  onChange={(event) => setLedgerView(event.target.value)}
                  className="rounded-lg border border-gray-800 bg-[#111] px-3 py-2 text-sm"
                >
                  <option value="tailor">By tailor</option>
                  <option value="detailed">Detailed list</option>
                  <option value="outfit">By outfit</option>
                  <option value="platform">By platform</option>
                </select>
              </div>
            </div>
            <div className="grid gap-3 sm:grid-cols-3">
              <Panel className="p-4">
                <p className="text-xs uppercase text-gray-500">
                  Lifetime pending
                </p>
                <p className="mt-1 text-2xl font-black text-rose-400">
                  ₹{pendingBalance.toLocaleString()}
                </p>
              </Panel>
              <Panel className="p-4">
                <p className="text-xs uppercase text-gray-500">
                  Earned in period
                </p>
                <p className="mt-1 text-2xl font-black text-[#cdfc4c]">
                  ₹{ledgerTotals.earned.toLocaleString()}
                </p>
                <p className="text-xs text-gray-500">
                  {ledgerTotals.pieces} pieces
                </p>
              </Panel>
              <Panel className="p-4">
                <p className="text-xs uppercase text-gray-500">
                  Paid in period
                </p>
                <p className="mt-1 text-2xl font-black text-sky-400">
                  ₹{ledgerTotals.paid.toLocaleString()}
                </p>
              </Panel>
            </div>
            <Panel className="grid gap-2 p-3 sm:grid-cols-4">
              <input
                type="date"
                value={ledgerStart}
                onChange={(event) => setLedgerStart(event.target.value)}
                className="rounded-lg border border-gray-800 bg-black px-3 py-2 text-sm"
              />
              <input
                type="date"
                value={ledgerEnd}
                onChange={(event) => setLedgerEnd(event.target.value)}
                className="rounded-lg border border-gray-800 bg-black px-3 py-2 text-sm"
              />
              <select
                value={ledgerType}
                onChange={(event) => setLedgerType(event.target.value)}
                className="rounded-lg border border-gray-800 bg-black px-3 py-2 text-sm"
              >
                <option value="all">All transactions</option>
                <option value="credits">Production only</option>
                <option value="debits">Payments only</option>
              </select>
              <label className="relative">
                <Search
                  size={14}
                  className="absolute left-3 top-3 text-gray-500"
                />
                <input
                  value={ledgerSearch}
                  onChange={(event) => setLedgerSearch(event.target.value)}
                  placeholder="Search ledger..."
                  className="w-full rounded-lg border border-gray-800 bg-black py-2 pl-9 pr-3 text-sm"
                />
              </label>
            </Panel>
            {ledgerView === "tailor" ? (
              <div className="grid gap-3 md:grid-cols-2">
                {tailors.map((name) => {
                  const rows = selectedLedgerEntries.filter(
                    (entry) => entry.tailor === name,
                  );
                  const earned = lifetimeEarned(name);
                  const paid = lifetimePaid(name);
                  return (
                    <Panel key={name} className="p-5">
                      <div className="flex items-center justify-between">
                        <h3 className="text-lg font-black">{name}</h3>
                        <div className="text-right">
                          <p className="text-[10px] uppercase text-gray-500">
                            Total pending
                          </p>
                          <p className="text-2xl font-black text-rose-400">
                            ₹{(earned - paid).toLocaleString()}
                          </p>
                        </div>
                      </div>
                      <div className="mt-4 grid grid-cols-2 gap-3">
                        <div className="rounded-xl bg-black p-3">
                          <p className="text-xs text-gray-500">
                            Earned in period
                          </p>
                          <p className="mt-1 font-black text-[#cdfc4c]">
                            ₹
                            {eligibleEntries(
                              filteredEntries.filter(
                                (entry) => entry.tailor === name,
                              ),
                            )
                              .reduce(
                                (sum, entry) => sum + Number(entry.amount || 0),
                                0,
                              )
                              .toLocaleString()}
                          </p>
                        </div>
                        <div className="rounded-xl bg-black p-3">
                          <p className="text-xs text-gray-500">
                            Paid in period
                          </p>
                          <p className="mt-1 font-black text-sky-400">
                            ₹
                            {filteredEntries
                              .filter(
                                (entry) =>
                                  entry.tailor === name &&
                                  entry.type === "payment",
                              )
                              .reduce(
                                (sum, entry) => sum + Number(entry.amount || 0),
                                0,
                              )
                              .toLocaleString()}
                          </p>
                        </div>
                      </div>
                      <p className="mt-3 text-xs text-gray-500">
                        {rows.length} records · lifetime earned ₹
                        {earned.toLocaleString()} · paid ₹
                        {paid.toLocaleString()}
                      </p>
                    </Panel>
                  );
                })}
              </div>
            ) : (
              <div className="space-y-3">
                {isAdmin && (() => {
                  const approvable = filteredEntries.filter(entry => entry.type === "production" && (entry.qcStatus === "pending" || entry.qcStatus === "rejected"));
                  if (!approvable.length) return null;
                  const chosenCount = approvable.filter(entry => selectedApprovals.has(entry.id)).length;
                  const allChosen = chosenCount === Math.min(approvable.length, 50);
                  return (
                    <Panel className="sticky top-2 z-20 space-y-2 p-3">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <label className="flex min-h-11 cursor-pointer items-center gap-2 text-sm font-bold">
                          <input type="checkbox" className="h-5 w-5 accent-[#cdfc4c]" disabled={saving} checked={allChosen} onChange={() => setSelectedApprovals(allChosen ? new Set() : new Set(approvable.slice(0, 50).map(entry => entry.id)))} />
                          Select all pending ({Math.min(approvable.length, 50)}{approvable.length > 50 ? ` of ${approvable.length}` : ""})
                        </label>
                        <button type="button" disabled={saving || !chosenCount} onClick={() => void approveSelected(approvable)} className="flex min-h-11 items-center gap-2 rounded-lg bg-[#cdfc4c] px-4 text-sm font-bold text-black disabled:opacity-40">
                          <CheckCircle size={16} />{saving && chosenCount ? "Approving…" : `Approve selected (${chosenCount})`}
                        </button>
                      </div>
                      {batchApprovalNote && <p role="alert" className="break-words text-xs text-amber-300">{batchApprovalNote}</p>}
                    </Panel>
                  );
                })()}
                {(ledgerView === "detailed"
                  ? filteredEntries
                  : filteredEntries.filter(
                      (entry) => entry.type === "production",
                    )
                ).map((entry) => (
                  <Panel
                    key={entry.id}
                    className={`overflow-visible p-0 ${entry.qcStatus === "rejected" ? "opacity-70" : ""}`}
                  >
                    {approvalFailure?.id === entry.id && <div role="alert" className="space-y-3 border-b border-rose-900 bg-rose-950/30 p-4 text-sm text-rose-200">
                      <p className="font-bold">{approvalFailure.message}</p>
                      <p>QC was not approved. No finished stock was added by this attempt.</p>
                      {entry.workType !== "Cut" && !["BR", "FC"].includes(entry.platform || "") && !entry.taskStockReceived && <div className="space-y-2">
                        <p>If this entry has no matching Online outfit, select the exact existing product below. Linking is audited and does not approve QC or add stock.</p>
                        <label className="block space-y-1">
                          <span>Online outfit for QC</span>
                          <select aria-label="Online outfit for QC" disabled={saving} value={approvalProductId} onChange={event => setApprovalProductId(event.target.value)} className="block w-full rounded-lg border border-gray-700 bg-black p-3 text-white">
                            <option value="">Select an existing Online Readymade outfit</option>
                            {inventoryCatalog.map(item => isInventoryRecord(item) && item.type === "outfit" && typeof item.id === "string" && typeof item.name === "string"
                              ? <option key={item.id} value={item.id}>{item.name}</option> : null)}
                          </select>
                        </label>
                        <p className="text-xs">If the correct product is missing, add it to Readymade inventory first, then refresh. Do not select a different style just to bypass this check.</p>
                        <button type="button" disabled={saving || !approvalProductId} onClick={() => void matchApprovalProduct(entry)} className="min-h-11 rounded-lg bg-sky-400 px-4 font-bold text-black disabled:opacity-50">Link outfit without approving</button>
                        {canSendToSamples(entry) && <div className="space-y-2 border-t border-rose-900 pt-3">
                          <p>New design or sample with no name yet? Send it to Samples instead. The tailor is paid, nothing is added to stock, and you can name it and add it to Inventory from Samples.</p>
                          <button type="button" disabled={saving} onClick={() => void sendToSamples(entry)} className="min-h-11 rounded-lg bg-violet-400 px-4 font-bold text-black disabled:opacity-50">Send to Samples instead</button>
                        </div>}
                        <p className="text-xs">Custom order for a store? Use ··· → Edit entry, set the store/channel to BR or FC, then Approve.</p>
                      </div>}
                    </div>}
                    <div className="grid min-w-0 gap-3 p-3 sm:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)_auto] sm:items-center sm:p-4">
                      <div className="flex min-w-0 items-center gap-3">
                        {isAdmin && entry.type === "production" && (entry.qcStatus === "pending" || entry.qcStatus === "rejected") && (
                          <input type="checkbox" aria-label={`Select ${formatProductName(entry.product)} by ${entry.tailor} for approval`} disabled={saving} checked={selectedApprovals.has(entry.id)}
                            onChange={() => {
                              if (!selectedApprovals.has(entry.id) && selectedApprovals.size >= 50) return tell("Approve up to 50 entries at a time.");
                              setSelectedApprovals(current => {
                                const next = new Set(current);
                                if (!next.delete(entry.id)) next.add(entry.id);
                                return next;
                              });
                            }}
                            className="h-5 w-5 shrink-0 accent-[#cdfc4c]" />
                        )}
                        {entry.type === "production" ? (
                          <TailorProductImage name={formatProductName(entry.product)} {...getProductPhoto(entry.product, entry.productId)} className="h-12 w-12" />
                        ) : (
                          <div className="grid h-10 w-10 shrink-0 place-items-center rounded-lg bg-black text-sky-400">
                            <Wallet size={18} />
                          </div>
                        )}
                        <div className="min-w-0">
                          <p className="truncate text-xs font-bold text-gray-400">{entry.tailor} · {docDate(entry)}</p>
                          <p className="break-words font-black">{entry.type === "payment" ? "Cash payout" : formatProductName(entry.product)}</p>
                          {entry.type === "payment" && entry.note && <p className="break-words text-xs text-gray-500">{entry.note}</p>}
                        </div>
                      </div>
                      <div className="min-w-0 space-y-1 text-xs text-gray-400">
                        {entry.type === "production" ? (
                          <>
                            <p className="break-words">{entry.platform || PLATFORMS[0]}{entry.orderNumber ? ` · ${entry.orderNumber}` : ""}</p>
                            <p className="break-words text-gray-500">{entry.totalPieces} pcs @ ₹{entry.pieceRate} · {Object.entries(entry.sizes || {}).filter(([, count]) => Number(count) > 0).map(([size, count]) => `${size}:${count}`).join(", ")}</p>
                            {entry.costSnapshot && <p className="break-words text-emerald-300">Cost ₹{Number(entry.costSnapshot.totalCostPerPiece).toFixed(2)}/outfit · Fabric ₹{Number(entry.costSnapshot.fabricCostPerPiece).toFixed(2)} + tailoring ₹{Number(entry.costSnapshot.tailoringCostPerPiece).toFixed(2)}</p>}
                            {entry.dispatchBasis && <p className="break-words text-amber-300">{entry.dispatchBasis}</p>}
                            {entry.sampleId && <p className="break-words text-violet-300">Sent to Samples · no stock added here · name it and add to Inventory from Samples</p>}
                            {entry.liveStartedAt && <p className="break-words text-sky-300">Production {elapsedProductionTime(entry.liveStartedAt, entry.liveSubmittedAt || entry.timestamp || "")} · Floor handover {entry.floorDeliveredAt ? elapsedProductionTime(entry.liveStartedAt, entry.floorDeliveredAt) : entry.qcStatus === "approved" ? "Not recorded" : "pending"}</p>}
                          </>
                        ) : <p>Payment</p>}
                      </div>
                      <div className="flex min-w-0 flex-wrap items-center justify-between gap-2 border-t border-gray-800 pt-2 sm:justify-end sm:border-0 sm:pt-0">
                        <div className="flex min-w-0 items-center gap-2">
                          <strong className={`shrink-0 whitespace-nowrap font-mono text-base tabular-nums ${entry.type === "payment" ? "text-sky-400" : entry.qcStatus === "rejected" ? "text-gray-500 line-through" : "text-[#cdfc4c]"}`}>
                            {entry.type === "payment" ? "−" : "+"}₹{Number(entry.amount || 0).toLocaleString()}
                          </strong>
                          {entry.type === "production" && <span className={`whitespace-nowrap rounded-md px-2 py-1 text-[10px] font-bold uppercase ${entry.qcStatus === "approved" ? "bg-green-950 text-green-300" : entry.qcStatus === "rejected" ? "bg-rose-950 text-rose-300" : "bg-amber-950 text-amber-300"}`}>{entry.qcStatus || "pending"}</span>}
                        </div>
                        {entry.type === "production" && (entry.qcStatus === "pending" || entry.qcStatus === "rejected") && (
                          <button type="button" disabled={saving} onClick={() => void approveEntry(entry, "approved")} className="flex shrink-0 items-center gap-2 rounded-lg bg-[#cdfc4c] px-3 py-2 text-xs font-bold text-black disabled:opacity-50">
                            <CheckCircle size={16} />Approve
                          </button>
                        )}
                        <details className="group relative">
                          <summary className="grid h-9 w-9 cursor-pointer list-none place-items-center rounded-lg border border-gray-800 text-gray-400 hover:text-white [&::-webkit-details-marker]:hidden">
                            <MoreHorizontal size={18} />
                            <span className="sr-only">Ledger actions</span>
                          </summary>
                          <div className="absolute right-0 top-full z-30 mt-1 flex min-w-40 flex-col rounded-lg border border-gray-700 bg-[#111] p-1 shadow-xl">
                            {entry.type === "production" && <button onClick={() => setLedgerPhoto(entry)} className="flex items-center gap-2 rounded-md px-3 py-2 text-left text-xs text-sky-300 hover:bg-gray-800"><Camera size={14} />View QC photos</button>}
                            {entry.type === "production" && (entry.qcStatus === "pending" || entry.qcStatus === "rejected") && (
                              <button onClick={() => void approveEntry(entry, "rejected")} className="flex items-center gap-2 rounded-md px-3 py-2 text-left text-xs text-rose-300 hover:bg-gray-800"><AlertCircle size={14} />Reject</button>
                            )}
                            {isAdmin && canSendToSamples(entry) && (
                              <button onClick={() => void sendToSamples(entry)} className="flex items-center gap-2 rounded-md px-3 py-2 text-left text-xs text-violet-300 hover:bg-gray-800"><ShoppingBag size={14} />Send to Samples</button>
                            )}
                            <button onClick={() => void editEntry(entry)} className="flex items-center gap-2 rounded-md px-3 py-2 text-left text-xs text-gray-300 hover:bg-gray-800"><Edit2 size={14} />{hasLockedProductionDetails(entry) ? entry.taskStockWorkflow === 2 ? "Edit rate / QC photos" : "Edit QC photos" : "Edit entry"}</button>
                            {!hasLockedProductionDetails(entry) && <button onClick={() => void deleteEntry(entry)} className="flex items-center gap-2 rounded-md px-3 py-2 text-left text-xs text-rose-300 hover:bg-gray-800"><Trash2 size={14} />Delete</button>}
                          </div>
                        </details>
                      </div>
                    </div>
                  </Panel>
                ))}
                {!filteredEntries.length && (
                  <Panel className="p-12 text-center text-gray-500">
                    No ledger entries found.
                  </Panel>
                )}
              </div>
            )}
          </section>
        )}

        {!loading && ledgerLoaded && activeTab === "pay" && (
          <section className="mx-auto w-full max-w-3xl space-y-5">
            <SectionTitle
              icon={IndianRupee}
              title={editingEntryId ? "Edit Payout" : "Settle Payouts"}
              subtitle="Record payments against the tailor ledger."
            />
            <Panel className="p-4 sm:p-6">
              <form onSubmit={handlePaySubmit} className="space-y-4">
                <div className="grid gap-3 sm:grid-cols-2">
                  <label className="text-xs font-bold uppercase text-gray-500">
                    Tailor
                    <select
                      value={payForm.tailor}
                      onChange={(event) =>
                        setPayForm((current) => ({
                          ...current,
                          tailor: event.target.value,
                        }))
                      }
                      className="mt-1 w-full rounded-lg border border-gray-800 bg-black px-3 py-3 text-sm font-normal text-white"
                    >
                      {tailors.map((name) => (
                        <option key={name}>{name}</option>
                      ))}
                    </select>
                  </label>
                  <label className="text-xs font-bold uppercase text-gray-500">
                    Payment date
                    <input
                      type="date"
                      value={payForm.date}
                      onChange={(event) =>
                        setPayForm((current) => ({
                          ...current,
                          date: event.target.value,
                        }))
                      }
                      className="mt-1 w-full rounded-lg border border-gray-800 bg-black px-3 py-3 text-sm font-normal text-white"
                    />
                  </label>
                </div>
                <div className="rounded-xl border border-sky-900/50 bg-sky-950/20 p-4">
                  <h3 className="mb-3 flex items-center gap-2 text-sm font-bold text-sky-300">
                    <Clock size={16} />
                    Review production earnings
                  </h3>
                  <div className="grid gap-2 sm:grid-cols-[1fr_auto_1fr]">
                    <input
                      type="date"
                      value={payForm.periodStart}
                      onChange={(event) =>
                        setPayForm((current) => ({
                          ...current,
                          periodStart: event.target.value,
                        }))
                      }
                      className="rounded-lg border border-gray-800 bg-black px-3 py-2 text-sm"
                    />
                    <span className="self-center text-center text-xs text-gray-500">
                      to
                    </span>
                    <input
                      type="date"
                      value={payForm.periodEnd}
                      onChange={(event) =>
                        setPayForm((current) => ({
                          ...current,
                          periodEnd: event.target.value,
                        }))
                      }
                      className="rounded-lg border border-gray-800 bg-black px-3 py-2 text-sm"
                    />
                  </div>
                  <div className="mt-3 grid gap-2 sm:grid-cols-2">
                    <button
                      type="button"
                      onClick={() =>
                        setPayForm((current) => ({
                          ...current,
                          amount: String(periodEarned),
                        }))
                      }
                      className="rounded-xl bg-black p-3 text-left"
                    >
                      <span className="block text-xs text-gray-500">
                        Earned in period · {periodPieces} approved pieces
                      </span>
                      <strong className="mt-1 block">
                        ₹{periodEarned.toLocaleString()} · Fill
                      </strong>
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        setPayForm((current) => ({
                          ...current,
                          amount: String(Math.max(0, tailorBalance)),
                        }))
                      }
                      className="rounded-xl bg-black p-3 text-left"
                    >
                      <span className="block text-xs text-gray-500">
                        Lifetime pending balance
                      </span>
                      <strong className="mt-1 block text-sky-300">
                        ₹{tailorBalance.toLocaleString()} · Fill
                      </strong>
                    </button>
                  </div>
                </div>
                <label className="block text-xs font-bold uppercase text-gray-500">
                  Final payment amount
                  <div className="mt-1 flex items-center rounded-lg border border-sky-900/50 bg-black px-3">
                    <IndianRupee size={19} className="text-sky-400" />
                    <input
                      type="number"
                      min="0.01"
                      step="0.01"
                      required
                      value={payForm.amount}
                      onChange={(event) =>
                        setPayForm((current) => ({
                          ...current,
                          amount: event.target.value,
                        }))
                      }
                      className="w-full bg-transparent py-3 text-xl font-black outline-none"
                    />
                  </div>
                </label>
                <label className="block text-xs font-bold uppercase text-gray-500">
                  Note
                  <input
                    value={payForm.note}
                    onChange={(event) =>
                      setPayForm((current) => ({
                        ...current,
                        note: event.target.value,
                      }))
                    }
                    placeholder="Optional"
                    className="mt-1 w-full rounded-lg border border-gray-800 bg-black px-3 py-3 text-sm font-normal text-white"
                  />
                </label>
                <button
                  disabled={saving}
                  className="w-full rounded-xl bg-sky-500 py-4 font-black text-white disabled:opacity-50"
                >
                  {saving
                    ? "Saving..."
                    : editingEntryId
                      ? "Update payment"
                      : "Confirm & log payment"}
                </button>
              </form>
            </Panel>
          </section>
        )}

        {!loading && ledgerLoaded && activeTab === "sign-off" && (
          <section className="mx-auto w-full max-w-3xl space-y-4 print:max-w-none">
            <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between print:hidden">
              <SectionTitle
                icon={PenTool}
                title="Production & Settlement Docket"
                subtitle="Review a period, sign, and print."
              />
              <div className="flex flex-wrap gap-2">
                <button
                  onClick={() => {
                    const range = getPayCycleDates(0);
                    setSignOffStart(range.start);
                    setSignOffEnd(range.end);
                    clearSignature();
                  }}
                  className="rounded-lg bg-gray-800 px-3 py-2 text-xs font-bold"
                >
                  This week
                </button>
                <button
                  onClick={() => {
                    const range = getPayCycleDates(1);
                    setSignOffStart(range.start);
                    setSignOffEnd(range.end);
                    clearSignature();
                  }}
                  className="rounded-lg bg-gray-800 px-3 py-2 text-xs font-bold"
                >
                  Last week
                </button>
                <select
                  value={printFormat}
                  onChange={(event) => setPrintFormat(event.target.value)}
                  className="rounded-lg border border-gray-800 bg-[#111] px-3 py-2 text-xs"
                >
                  <option value="a4">A4 printer</option>
                  <option value="thermal">Label printer 4×6</option>
                </select>
                <button
                  onClick={() => window.print()}
                  className="flex items-center gap-2 rounded-lg bg-gray-800 px-3 py-2 text-xs font-bold"
                >
                  <Printer size={15} />
                  Print
                </button>
              </div>
            </div>
            <div className="grid gap-2 sm:grid-cols-3 print:hidden">
              <select
                value={signOffTailor}
                onChange={(event) => {
                  setSignOffTailor(event.target.value);
                  clearSignature();
                }}
                className="rounded-lg border border-gray-800 bg-[#111] px-3 py-2 text-sm"
              >
                {tailors.map((name) => (
                  <option key={name}>{name}</option>
                ))}
              </select>
              <input
                type="date"
                value={signOffStart}
                onChange={(event) => {
                  setSignOffStart(event.target.value);
                  clearSignature();
                }}
                className="rounded-lg border border-gray-800 bg-[#111] px-3 py-2 text-sm"
              />
              <input
                type="date"
                value={signOffEnd}
                onChange={(event) => {
                  setSignOffEnd(event.target.value);
                  clearSignature();
                }}
                className="rounded-lg border border-gray-800 bg-[#111] px-3 py-2 text-sm"
              />
            </div>
            <div
              className={`mx-auto w-full bg-white p-5 text-black shadow-2xl sm:p-10 ${printFormat === "thermal" ? "max-w-[4in]" : "max-w-3xl"} print:max-w-none print:p-0 print:shadow-none`}
            >
              <header className="mb-5 border-b-2 border-dashed border-gray-300 pb-4 text-center">
                <h2 className="text-3xl font-black uppercase text-black">
                  Poshakh
                </h2>
                <p className="text-xs uppercase tracking-widest text-gray-500">
                  Production & Settlement Docket
                </p>
              </header>
              <div className="mb-5 flex justify-between border-b border-gray-200 pb-4 text-sm">
                <div>
                  <p className="text-[10px] uppercase text-gray-400">
                    Settlement period
                  </p>
                  <strong>
                    {signOffStart} to {signOffEnd}
                  </strong>
                </div>
                <div className="text-right">
                  <p className="text-[10px] uppercase text-gray-400">Tailor</p>
                  <strong className="text-xl uppercase">{signOffTailor}</strong>
                </div>
              </div>
              <h3 className="mb-2 bg-gray-50 p-2 text-xs font-bold uppercase tracking-widest text-gray-500">
                Production log
              </h3>
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead>
                    <tr className="border-b border-dashed border-gray-300 text-gray-500">
                      <th className="py-2">Date / details</th>
                      <th className="py-2 text-center">Qty</th>
                      <th className="py-2 text-right">Value</th>
                    </tr>
                  </thead>
                  <tbody>
                    {signOffProduction.map((entry) => (
                      <tr
                        key={entry.id}
                        className="border-b border-dashed border-gray-200"
                      >
                        <td className="py-2">
                          <span className="block text-[10px] text-gray-400">
                            {docDate(entry)}
                          </span>
                          <strong>{formatProductName(entry.product)}</strong>
                          <span className="block text-[9px] text-gray-500">
                            {entry.platform || PLATFORMS[0]} ·{" "}
                            {Object.entries(entry.sizes || {})
                              .map(([size, qty]) => `${size}(${qty})`)
                              .join(", ")}
                          </span>
                        </td>
                        <td className="text-center font-bold">
                          {entry.totalPieces}
                        </td>
                        <td
                          className={`text-right font-bold ${entry.qcStatus === "rejected" ? "text-gray-400 line-through" : ""}`}
                        >
                          ₹{entry.amount}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              {signOffPayments.length > 0 && (
                <>
                  <h3 className="mb-2 mt-5 bg-emerald-50 p-2 text-xs font-bold uppercase tracking-widest text-emerald-700">
                    Payment advances
                  </h3>
                  {signOffPayments.map((entry) => (
                    <div
                      key={entry.id}
                      className="flex justify-between border-b border-dashed border-gray-200 py-2 text-xs"
                    >
                      <span>
                        {docDate(entry)} · {entry.note || "Cash payout"}
                      </span>
                      <strong className="text-emerald-700">
                        −₹{entry.amount}
                      </strong>
                    </div>
                  ))}
                </>
              )}
              <div className="my-5 grid grid-cols-2 gap-2 border-t-2 border-black pt-4 sm:grid-cols-4">
                <div className="bg-gray-50 p-3">
                  <span className="text-[9px] uppercase text-gray-400">
                    Pieces
                  </span>
                  <strong className="block text-lg">
                    {totalPieces(signOffProduction)}
                  </strong>
                </div>
                <div className="bg-gray-50 p-3">
                  <span className="text-[9px] uppercase text-gray-400">
                    Earned
                  </span>
                  <strong className="block text-lg">₹{signOffEarned}</strong>
                </div>
                <div className="bg-emerald-50 p-3">
                  <span className="text-[9px] uppercase text-emerald-600">
                    Cash paid
                  </span>
                  <strong className="block text-lg text-emerald-700">
                    ₹{signOffPaid}
                  </strong>
                </div>
                <div className="bg-orange-50 p-3">
                  <span className="text-[9px] uppercase text-orange-600">
                    Period balance
                  </span>
                  <strong className="block text-lg text-orange-700">
                    ₹{signOffEarned - signOffPaid}
                  </strong>
                </div>
              </div>
              <div className="rounded-xl border-2 border-dashed border-gray-300 p-3 text-center">
                <h3 className="mb-2 text-xs font-bold uppercase tracking-widest text-gray-500">
                  Tailor authorization
                </h3>
                <canvas
                  ref={signatureCanvas}
                  width={800}
                  height={240}
                  onPointerDown={(event) => {
                    if (signatureLocked) return;
                    const canvas = event.currentTarget;
                    const rect = canvas.getBoundingClientRect();
                    const context = canvas.getContext("2d");
                    if (!context) return;
                    context.beginPath();
                    context.moveTo(
                      ((event.clientX - rect.left) * canvas.width) / rect.width,
                      ((event.clientY - rect.top) * canvas.height) /
                        rect.height,
                    );
                    setIsDrawing(true);
                    canvas.setPointerCapture(event.pointerId);
                  }}
                  onPointerMove={drawSignature}
                  onPointerUp={() => setIsDrawing(false)}
                  onPointerCancel={() => setIsDrawing(false)}
                  className="h-28 w-full touch-none border border-gray-300 bg-gray-50"
                />
                {!signatureLocked && (
                  <p className="mt-1 text-xs text-gray-400 print:hidden">
                    Sign here
                  </p>
                )}
                <div className="mt-2 flex justify-center gap-4 print:hidden">
                  <button
                    onClick={clearSignature}
                    className="text-xs font-bold uppercase text-gray-500"
                  >
                    Clear
                  </button>
                  <button
                    onClick={() => setSignatureLocked(true)}
                    className="rounded-lg bg-black px-4 py-2 text-xs font-bold uppercase text-white"
                  >
                    Lock signature
                  </button>
                </div>
              </div>
            </div>
          </section>
        )}

        {!loading && ledgerLoaded && activeTab === "setup" && (
          <section className="mx-auto w-full max-w-5xl space-y-5">
            <SectionTitle
              icon={Settings}
              title="App Configuration"
              subtitle="Manage the tailor team and product catalog."
            />
            <Panel className="grid gap-5 p-4 sm:grid-cols-2 sm:p-6">
              <label className="text-xs font-bold uppercase tracking-widest text-gray-500">
                Tailor team · one per line
                <textarea
                  value={teamText}
                  onChange={(event) => setTeamText(event.target.value)}
                  className="mt-2 h-64 w-full resize-y rounded-xl border border-gray-800 bg-black p-3 font-mono text-sm text-white"
                  placeholder={"Sajid\nRustom"}
                />
              </label>
              <label className="text-xs font-bold uppercase tracking-widest text-gray-500">
                Product catalog · name and image URL
                <textarea
                  value={catalogText}
                  onChange={(event) => setCatalogText(event.target.value)}
                  className="mt-2 h-64 w-full resize-y rounded-xl border border-gray-800 bg-black p-3 font-mono text-sm text-white"
                  placeholder={"Wrap Around Dress\thttps://..."}
                />
              </label>
              <button
                disabled={saving}
                onClick={() => void saveSetup()}
                className="rounded-xl bg-[#cdfc4c] py-3 font-black text-black disabled:opacity-50 sm:col-span-2"
              >
                {saving ? "Saving..." : "Save configuration"}
              </button>
            </Panel>
            <div className="border-t border-gray-800 pt-5">
              <SectionTitle
                icon={FileText}
                title="Data & Reports"
                subtitle="Export the tailor ledger for accounting."
              />
            </div>
            <Panel className="grid gap-3 p-4 sm:grid-cols-2">
              <select
                value={reportForm.type}
                onChange={(event) =>
                  setReportForm((current) => ({
                    ...current,
                    type: event.target.value,
                  }))
                }
                className="rounded-lg border border-gray-800 bg-black px-3 py-3 text-sm"
              >
                <option value="ledger">Detailed ledger</option>
                <option value="settlement">Tailor settlement</option>
                <option value="production">Production by style</option>
              </select>
              <select
                value={reportForm.tailor}
                onChange={(event) =>
                  setReportForm((current) => ({
                    ...current,
                    tailor: event.target.value,
                  }))
                }
                className="rounded-lg border border-gray-800 bg-black px-3 py-3 text-sm"
              >
                <option>All</option>
                {tailors.map((name) => (
                  <option key={name}>{name}</option>
                ))}
              </select>
              <input
                type="date"
                value={reportForm.startDate}
                onChange={(event) =>
                  setReportForm((current) => ({
                    ...current,
                    startDate: event.target.value,
                  }))
                }
                className="rounded-lg border border-gray-800 bg-black px-3 py-3 text-sm"
              />
              <input
                type="date"
                value={reportForm.endDate}
                onChange={(event) =>
                  setReportForm((current) => ({
                    ...current,
                    endDate: event.target.value,
                  }))
                }
                className="rounded-lg border border-gray-800 bg-black px-3 py-3 text-sm"
              />
              <button
                onClick={downloadReport}
                className="flex items-center justify-center gap-2 rounded-xl bg-white py-3 font-black text-black sm:col-span-2"
              >
                <Download size={17} />
                Generate & download CSV
              </button>
            </Panel>
          </section>
        )}
      </div>

      {ledgerPhoto && (
        <div
          className="fixed inset-0 z-[100] flex items-center justify-center bg-black/95 p-4"
          onClick={() => setLedgerPhoto(null)}
        >
          <div
            className="w-full max-w-6xl"
            onClick={(event) => event.stopPropagation()}
          >
            <button
              onClick={() => setLedgerPhoto(null)}
              className="mb-3 rounded-lg bg-gray-800 px-3 py-2 text-sm"
            >
              Close
            </button>
            <div className="grid gap-3 sm:grid-cols-3">
              {Object.entries(ledgerPhoto.imageUrls || {})
                .filter(([, image]) => Boolean(image))
                .map(([slot, image]) => (
                  <figure key={slot} className="text-center">
                    <figcaption className="mb-2 text-xs font-bold uppercase text-[#cdfc4c]">
                      {ledgerPhoto.workType === "Cut" && slot === "chest"
                        ? "Fabric proof"
                        : slot}
                    </figcaption>
                    <img
                      src={String(image)}
                      alt={`${slot} QC`}
                      className="max-h-[70vh] w-full rounded-xl object-contain"
                    />
                  </figure>
                ))}
            </div>
            <p className="mt-3 text-center text-sm text-gray-300">
              {ledgerPhoto.tailor} · {formatProductName(ledgerPhoto.product)} ·{" "}
              {ledgerPhoto.totalPieces} pieces
            </p>
          </div>
        </div>
      )}
      <style jsx global>{`
        @media print {
          body * {
            visibility: hidden;
          }
          .print\\:bg-white,
          .print\\:bg-white * {
            visibility: visible;
          }
          nav,
          header,
          button {
            display: none !important;
          }
          @page {
            margin: 10mm;
          }
        }
        @media print {
          body {
            background: white !important;
          }
        }
      `}</style>
    </div>
  );
}

export default function TailorFloorDashboard(props: Props) {
  if (props.userProfile?.role === "staff" && !(props.userProfile.teamRole === "manager" && props.userProfile.storeId === "br"))
    return <TailorFloorStaff {...props} />;
  return <TailorFloorAdminDashboard {...props} />;
}
