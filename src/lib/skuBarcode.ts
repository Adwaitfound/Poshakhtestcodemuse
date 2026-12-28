/**
 * SKU & Barcode utilities for Poshakh inventory
 *
 * SKU Format: [CATEGORY]-[STYLE]-[SIZE]-[COLOR/PATTERN]
 * Examples:
 *   FAB-SILK-NA-GRN     (Fabric: Green Silk, no size)
 *   OUT-MIRAE-M-BLK     (Outfit: Mirae Suit, size M, Black)
 *   OUT-MIRAE-XL-BLK    (Outfit: Mirae Suit, size XL, Black)
 */

// ─── Category Codes ─────────────────────────────────────────────
const CATEGORY_MAP: Record<string, string> = {
  fabric: "FAB",
  outfit: "OUT",
};

// ─── Common color/pattern keywords → short codes ────────────────
const COLOR_CODES: Record<string, string> = {
  red: "RED", maroon: "MRN", crimson: "CRM", scarlet: "SCR",
  blue: "BLU", navy: "NVY", royal: "RYL", sky: "SKY", cobalt: "CBT", indigo: "IND",
  green: "GRN", olive: "OLV", emerald: "EMR", lime: "LIM", sage: "SAG", teal: "TEL",
  yellow: "YLW", gold: "GLD", mustard: "MST", lemon: "LMN",
  orange: "ORG", coral: "CRL", peach: "PCH", rust: "RST",
  pink: "PNK", rose: "ROS", blush: "BLS", magenta: "MGT", fuchsia: "FCS",
  purple: "PRP", violet: "VLT", lavender: "LVN", plum: "PLM", mauve: "MVE",
  white: "WHT", ivory: "IVR", cream: "CRM", pearl: "PRL", off: "OFW",
  black: "BLK", charcoal: "CHR", onyx: "ONX",
  grey: "GRY", gray: "GRY", silver: "SLV", ash: "ASH",
  brown: "BRN", tan: "TAN", beige: "BEG", khaki: "KHK", chocolate: "CHO", coffee: "COF", camel: "CML",
  multi: "MLT", rainbow: "RBW", floral: "FLR", stripe: "STP", check: "CHK",
  print: "PRT", polka: "PLK", plaid: "PLD", paisley: "PSL", abstract: "ABS",
  solid: "SLD", plain: "PLN", dyed: "DYD",
  silk: "SLK", cotton: "CTN", chiffon: "CHF", georgette: "GGT", satin: "SAT",
  velvet: "VLV", linen: "LNN", organza: "ORG", net: "NET", lace: "LAC",
  banarasi: "BNR", chanderi: "CHN", tussar: "TSR", dupion: "DPN", raw: "RAW",
};

// ─── SKU Generation ─────────────────────────────────────────────

interface InventoryItem {
  id: string;
  name: string;
  type: string;
  sku?: string;
  stock_breakdown?: Record<string, number | string>;
  website_product_name?: string;
}

function extractStyleCode(name: string | undefined): string {
  if (!name) return "ITEM";
  const skip = new Set([
    "the", "a", "an", "in", "on", "for", "with", "and", "or", "new", "set", "suit",
  ]);
  const words = name
    .trim()
    .split(/\s+/)
    .filter((w) => !skip.has(w.toLowerCase()));
  const word = (words[0] || "ITEM")
    .replace(/[^A-Za-z0-9]/g, "")
    .toUpperCase();
  return word.substring(0, 5) || "ITEM";
}

function extractColorCode(name: string | undefined): string {
  if (!name) return "STD";
  const lower = name.toLowerCase();
  for (const [keyword, code] of Object.entries(COLOR_CODES)) {
    if (lower.includes(keyword)) return code;
  }
  const words = name.trim().split(/\s+/);
  const last = words[words.length - 1] || "";
  return (
    last
      .replace(/[^A-Za-z0-9]/g, "")
      .substring(0, 3)
      .toUpperCase() || "STD"
  );
}

export function generateSKU(
  item: { name: string; type: string },
  size?: string
): string {
  const category = CATEGORY_MAP[item.type] || "OTH";
  const style = extractStyleCode(item.name);
  const sizeCode = item.type === "fabric" ? "NA" : size || "NA";
  const color = extractColorCode(item.name);
  return `${category}-${style}-${sizeCode}-${color}`;
}

export function generateUniqueSKU(
  item: { name: string; type: string },
  size: string,
  existingSKUs: string[] = []
): string {
  const base = generateSKU(item, size);
  if (!existingSKUs.includes(base)) return base;
  let i = 2;
  while (existingSKUs.includes(`${base}-${i}`)) i++;
  return `${base}-${i}`;
}

export function parseSKU(sku: string): {
  category: string;
  style: string;
  size: string;
  color: string;
} {
  const parts = (sku || "").split("-");
  return {
    category: parts[0] || "",
    style: parts[1] || "",
    size: parts[2] || "",
    color: parts[3] || "",
  };
}

export function getOutfitSizeSKUs(
  item: InventoryItem
): Array<{ size: string; sku: string; qty: number }> {
  if (item.type !== "outfit") return [];
  const sizes = ["XS", "S", "M", "L", "XL", "XXL"];
  return sizes.map((size) => {
    let sku: string;
    if (item.sku) {
      const parts = item.sku.split("-");
      if (parts.length >= 4) {
        parts[2] = size;
        sku = parts.join("-");
      } else {
        sku = generateSKU(item, size);
      }
    } else {
      sku = generateSKU(item, size);
    }
    return {
      size,
      sku,
      qty: parseInt(String(item.stock_breakdown?.[size])) || 0,
    };
  });
}

export function lookupByBarcode(
  scannedValue: string,
  inventoryItems: InventoryItem[]
): { item: InventoryItem | null; size: string | null } {
  if (!scannedValue || !inventoryItems?.length)
    return { item: null, size: null };

  const val = scannedValue.trim().toUpperCase();

  // 1. Exact SKU match (stored sku field)
  const exactMatch = inventoryItems.find(
    (i) => i.sku && i.sku.toUpperCase() === val
  );
  if (exactMatch) return { item: exactMatch, size: null };

  // 2. Size-variant SKU match
  const parsed = parseSKU(val);
  if (parsed.category && parsed.style) {
    for (const item of inventoryItems) {
      if (item.sku) {
        const itemParsed = parseSKU(item.sku);
        if (
          itemParsed.category === parsed.category &&
          itemParsed.style === parsed.style &&
          itemParsed.color === parsed.color
        ) {
          const detectedSize = parsed.size !== "NA" ? parsed.size : null;
          return { item, size: detectedSize };
        }
      }
    }
  }

  // 3. Match against dynamically generated SKU
  for (const item of inventoryItems) {
    const genSKU = generateSKU(item).toUpperCase();
    if (genSKU === val) {
      return { item, size: null };
    }
    if (item.type === "outfit") {
      const genParsed = parseSKU(genSKU);
      if (
        parsed.category === genParsed.category &&
        parsed.style === genParsed.style &&
        parsed.color === genParsed.color
      ) {
        const detectedSize = parsed.size !== "NA" ? parsed.size : null;
        return { item, size: detectedSize };
      }
    }
  }

  // 4. Fallback: search by name
  const lower = scannedValue.trim().toLowerCase();
  const nameMatch = inventoryItems.find(
    (i) =>
      i.name?.toLowerCase() === lower ||
      i.website_product_name?.toLowerCase() === lower
  );
  if (nameMatch) return { item: nameMatch, size: null };

  // 5. Partial name match
  const partialMatch = inventoryItems.find((i) => {
    const itemName = i.name?.toLowerCase();
    if (!itemName || itemName.length < 3) return false;
    return lower.includes(itemName) || itemName.includes(lower);
  });
  if (partialMatch) return { item: partialMatch, size: null };

  return { item: null, size: null };
}
