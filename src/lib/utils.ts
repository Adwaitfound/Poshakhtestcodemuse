// Images are compressed to WebP (800x800 max) when uploaded. Lists should use
// thumbUrl() so phones do not download the full image for a small card.
export function imgUrl(url: string | null | undefined): string {
  if (!url) return ''
  return url
}

export function thumbUrl(url: string | null | undefined, width = 200): string {
  if (!url) return ''
  try {
    const parsed = new URL(url)
    const marker = '/storage/v1/object/public/'
    const index = parsed.pathname.indexOf(marker)
    if (index === -1) return url
    parsed.pathname = `${parsed.pathname.slice(0, index)}/storage/v1/render/image/public/${parsed.pathname.slice(index + marker.length)}`
    parsed.searchParams.set('width', String(width))
    parsed.searchParams.set('quality', '70')
    parsed.searchParams.set('resize', 'cover')
    return parsed.toString()
  } catch {
    return url
  }
}

export const FABRICS_TABLE = "fabrics";
export const ORDERS_TABLE = "production_orders";
export const CUSTOMERS_TABLE = "customers";
export const SAMPLES_TABLE = "samples";
export const AVERAGE_SELLING_PRICE = 1200;

// Default costs applied to every order regardless of source (scan, manual, FC, etc.)
// Keeping this centralized avoids cost drift between insert paths.
export const DEFAULT_ORDER_COSTS = {
  acquisitionCost: 500,
  stitchingCost: 250,
  fabricCost: 200,
  deliveryCost: 150,
  shippingCost: 0,
  codCharge: 0,
} as const;

// Safe numeric coercion. Returns fallback when value is null/undefined/NaN/empty string.
export const toNum = (val: unknown, fallback: number = 0): number => {
  if (val === null || val === undefined || val === "") return fallback;
  if (typeof val === "number") return isFinite(val) ? val : fallback;
  const n = parseFloat(String(val));
  return isFinite(n) ? n : fallback;
};

// Safe integer coercion.
export const toInt = (val: unknown, fallback: number = 0): number => {
  if (val === null || val === undefined || val === "") return fallback;
  if (typeof val === "number") return isFinite(val) ? Math.trunc(val) : fallback;
  const n = parseInt(String(val), 10);
  return isFinite(n) ? n : fallback;
};

// Platform constants
export const PLATFORMS = ["Shopify", "Shopdeck", "Myntra", "Amazon", "Other"] as const;
export type Platform = (typeof PLATFORMS)[number];

export const PLATFORM_COLORS: Record<
  Platform,
  {
    bg: string;
    text: string;
    border: string;
    chip: string;
    chipText: string;
    emoji: string;
    light: string;
    accent: string;
  }
> = {
  Shopify: {
    bg: "bg-green-600/80",
    text: "text-white",
    border: "border-green-500",
    chip: "bg-green-500",
    chipText: "text-white",
    emoji: "🛍️",
    light: "bg-green-50",
    accent: "text-green-600",
  },
  Shopdeck: {
    bg: "bg-blue-600/80",
    text: "text-white",
    border: "border-blue-500",
    chip: "bg-blue-500",
    chipText: "text-white",
    emoji: "🏪",
    light: "bg-blue-50",
    accent: "text-blue-600",
  },
  Myntra: {
    bg: "bg-pink-600/80",
    text: "text-white",
    border: "border-pink-500",
    chip: "bg-pink-500",
    chipText: "text-white",
    emoji: "👗",
    light: "bg-pink-50",
    accent: "text-pink-600",
  },
  Amazon: {
    bg: "bg-amber-600/80",
    text: "text-white",
    border: "border-amber-500",
    chip: "bg-amber-500",
    chipText: "text-white",
    emoji: "📦",
    light: "bg-amber-50",
    accent: "text-amber-600",
  },
  Other: {
    bg: "bg-gray-600/80",
    text: "text-white",
    border: "border-gray-500",
    chip: "bg-gray-500",
    chipText: "text-white",
    emoji: "🏷️",
    light: "bg-gray-50",
    accent: "text-gray-600",
  },
};

// Normalize platform name — handles legacy "Shopodeck" and unknown values
export const normalizePlatform = (platform: string | null | undefined): Platform => {
  if (!platform) return "Other";
  const p = platform.trim();
  if (p === "Shopodeck" || p === "Shopdeck") return "Shopdeck";
  if (p === "Myntra") return "Myntra";
  if (p === "Amazon") return "Amazon";
  if (p === "Shopify") return "Shopify";
  if (p === "Other") return "Other";
  // Fuzzy match
  const lower = p.toLowerCase();
  if (lower.includes("myntra")) return "Myntra";
  if (lower.includes("amazon")) return "Amazon";
  if (lower.includes("shopdeck") || lower.includes("shopodeck")) return "Shopdeck";
  if (lower.includes("shopify")) return "Shopify";
  return "Other";
};

// Auto-detect platform from order number format
export const detectPlatform = (orderNumber: string | null | undefined): Platform | null => {
  if (!orderNumber) return null;
  const num = orderNumber.trim();

  // Amazon: 3-segment hyphenated like 402-1234567-1234567 or 171-XXXXXXX
  if (/^\d{3}-\d{5,}-\d{5,}$/.test(num)) return "Amazon";
  if (/amzn|amazon/i.test(num)) return "Amazon";

  // Myntra: Typically long digit-only (10+ digits) or starts with MYN/MNTR
  if (/^(MYN|MNTR)/i.test(num)) return "Myntra";
  if (/^\d{10,}$/.test(num)) return "Myntra";

  // Shopdeck: SD- prefix or SDXXXXXXXX
  if (/^SD[-_]/i.test(num)) return "Shopdeck";
  if (/^SD\d{6,}/i.test(num)) return "Shopdeck";

  // PoshakhFC offline orders
  if (/^poshakhfc|^fc-\d/i.test(num)) return "Other";

  // Shopify: #NNNN, short numbers (1-6 digits), PF- prefix
  if (/^#?\d{1,6}$/.test(num)) return "Shopify";
  if (/^PF-/i.test(num)) return "Shopify";

  return null; // Unknown — let user override
};

export const ALLOWED_USERS = [
  { id: 1, name: "Adwait", designation: "Owner" },
  { id: 2, name: "Avani", designation: "Owner" },
  { id: 3, name: "Binay", designation: "Staff" },
];

// Single source of truth for owner/admin checks. Prefer explicit role when available,
// fall back to matching the ALLOWED_USERS list by name/designation so UI still works
// while the `role` field is being populated everywhere.
export const isOwner = (user: { name?: string; role?: string; designation?: string } | null | undefined): boolean => {
  if (!user) return false;
  if (user.role === 'admin' || user.role === 'owner') return true;
  if (user.designation === 'Owner') return true;
  return ALLOWED_USERS.some(u => u.designation === 'Owner' && u.name === user.name);
};

// Shared constants
export const SIZE_ORDER = ['XXS', 'XS', 'S', 'M', 'L', 'XL', 'XXL'] as const
export const STOCK_BREAKDOWN_TEMPLATE: Record<string, number> = {
  XXS: 0,
  XS: 0,
  S: 0,
  M: 0,
  L: 0,
  XL: 0,
  XXL: 0,
};

// Utility to generate placeholder image URL
export const generatePlaceholderImage = (
  name: string,
  color: string = "2e7d32"
): string => {
  const initials = name.substring(0, 2).toUpperCase();
  return `https://placehold.co/150x150/${color}/ffffff?text=${initials}`;
};

export const fileToBase64 = (file: File): Promise<string> =>
  new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.readAsDataURL(file);
    reader.onload = () => resolve(reader.result as string);
    reader.onerror = (e) =>
      reject(
        new Error(
          "Failed to read file: " +
            ((e as unknown as Error)?.message || "unknown error")
        )
      );
  });

// Upload image to Supabase Storage bucket 'images', returning the public CDN URL.
// Compresses to WebP (800×800 max, 0.72 quality) before upload.
// Falls back to base64 data URL if upload fails so the app never breaks.
export const uploadImage = (
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  supabase: any,
  file: File,
  pathPrefix: string = ''
): Promise<string> =>
  new Promise((resolve) => {
    const img = new Image()
    const url = URL.createObjectURL(file)
    img.onload = () => {
      URL.revokeObjectURL(url)
      const maxW = 800, maxH = 800
      let { width, height } = img
      if (width > maxW || height > maxH) {
        const ratio = Math.min(maxW / width, maxH / height)
        width = Math.round(width * ratio)
        height = Math.round(height * ratio)
      }
      const canvas = document.createElement('canvas')
      canvas.width = width
      canvas.height = height
      const ctx = canvas.getContext('2d')!
      ctx.drawImage(img, 0, 0, width, height)
      canvas.toBlob(async (blob) => {
        if (!blob) {
          // Canvas failed to produce a blob — treat as a hard failure rather than embedding base64
          resolve('')
          return
        }
        const fileName = `${pathPrefix}${Date.now()}_${Math.random().toString(36).slice(2)}.webp`
        const { error } = await supabase.storage.from('images').upload(fileName, blob, {
          contentType: 'image/webp',
          upsert: true,
        })
        if (error) {
          // Surface the failure instead of silently embedding a multi-MB base64 blob into the DB row
          console.error('[uploadImage] Storage upload failed:', error)
          resolve('')
          return
        }
        const { data } = supabase.storage.from('images').getPublicUrl(fileName)
        resolve(data.publicUrl)
      }, 'image/webp', 0.72)
    }
    img.onerror = () => { URL.revokeObjectURL(url); resolve('') }
    img.src = url
  })

// Compress image to fit within maxWidth/maxHeight and target quality
// Returns a base64 data URL
export const compressImage = (
  file: File,
  maxWidth: number = 400,
  maxHeight: number = 400,
  quality: number = 0.5
): Promise<string> =>
  new Promise((resolve, reject) => {
    const img = new Image();
    const url = URL.createObjectURL(file);
    img.onload = () => {
      URL.revokeObjectURL(url);
      let { width, height } = img;
      if (width > maxWidth || height > maxHeight) {
        const ratio = Math.min(maxWidth / width, maxHeight / height);
        width = Math.round(width * ratio);
        height = Math.round(height * ratio);
      }
      const canvas = document.createElement("canvas");
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext("2d")!;
      ctx.drawImage(img, 0, 0, width, height);
      // Prefer WebP (30-50% smaller than JPEG); fall back to JPEG if not supported
      const webp = canvas.toDataURL("image/webp", quality);
      if (webp.startsWith("data:image/webp")) {
        resolve(webp);
      } else {
        resolve(canvas.toDataURL("image/jpeg", quality));
      }
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error("Failed to load image for compression"));
    };
    img.src = url;
  });

export const cleanNumber = (val: unknown): number => {
  if (typeof val === "number") return val;
  if (!val) return 0;
  const strVal = val.toString();
  const cleaned = strVal.replace(/[^0-9.-]/g, "");
  return parseFloat(cleaned) || 0;
};

export const getOutfitTotal = (
  breakdown: Record<string, number | string> | null | undefined
): number =>
  Object.values(breakdown || {}).reduce(
    (a: number, b) => a + (parseInt(String(b)) || 0),
    0
  );

export const calculateOutfitMakingCost = (
  outfit: {
    stitchingCost?: string | number;
    lengthRequiredPerOutfit?: string | number;
    parentFabricId?: string;
  } | null,
  allItems: Array<{ id: string; costPerMeter?: string | number }>
): number => {
  const stitch = parseFloat(String(outfit?.stitchingCost)) || 0;
  let fabricCost = 0;
  const reqLength =
    parseFloat(String(outfit?.lengthRequiredPerOutfit)) || 0;
  if (outfit?.parentFabricId && reqLength > 0) {
    const parent = allItems.find((f) => f.id === outfit.parentFabricId);
    if (parent) {
      fabricCost = (parseFloat(String(parent.costPerMeter)) || 0) * reqLength;
    }
  }
  return stitch + fabricCost;
};

// Pricing utilities
export const parsePrice = (value: string | number | undefined): number =>
  parseFloat(String(value)) || 0;

export const formatCurrency = (
  value: string | number | undefined,
  decimals: number = 0
): string => {
  const num = parseFloat(String(value)) || 0;
  return `₹${num.toFixed(decimals)}`;
};

export const calculateActualCost = (
  baseCost: string | number,
  transportCost: string | number,
  otherCosts: string | number,
  length: string | number
): number => {
  const base = parseFloat(String(baseCost)) || 0;
  const transport = parseFloat(String(transportCost)) || 0;
  const other = parseFloat(String(otherCosts)) || 0;
  const len = parseFloat(String(length)) || 1;
  return base + (transport + other) / len;
};
