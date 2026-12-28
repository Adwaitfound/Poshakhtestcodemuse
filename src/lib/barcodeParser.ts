/**
 * Barcode Parser - Extracts data from QR code/barcode scans
 * Supports multiple formats: JSON, pipe-delimited, semicolon-delimited
 */

interface ParsedItem {
  name: string;
  quantity: number;
  size: string;
  raw: string;
}

interface NormalizedData {
  type: string;
  format: string;
  raw: string;
  platform: string;
  orderNumber: string;
  customerName: string;
  phone: string;
  address: string;
  invoiceNumber: string;
  totalPrice: string;
  items: ParsedItem[];
  quantity: number;
  error?: string;
}

interface RawParsed {
  orderNumber?: string;
  customerName?: string;
  phone?: string;
  address?: string;
  invoiceNumber?: string;
  totalPrice?: string;
  items?: string;
  item?: string;
  quantity?: string;
  qty?: string;
  raw?: string;
  platform?: string;
  source?: string;
  price?: string;
  total?: string;
  error?: string;
  [key: string]: unknown;
}

export function parseBarcodeData(barcodeText: string | null | undefined): NormalizedData {
  if (!barcodeText || typeof barcodeText !== "string") {
    return {
      type: "unknown",
      format: "unknown",
      raw: String(barcodeText ?? ""),
      platform: "",
      orderNumber: "",
      customerName: "",
      phone: "",
      address: "",
      invoiceNumber: "",
      totalPrice: "",
      items: [],
      quantity: 1,
      error: "Invalid barcode data",
    };
  }

  const text = barcodeText.trim();
  console.log("🔍 RAW BARCODE TEXT:", text);
  console.log("📏 Length:", text.length);

  let parsed: RawParsed | null = null;

  // Try JSON format first
  try {
    const json = JSON.parse(text);
    if (json && typeof json === "object") {
      parsed = { ...json, raw: text };
      console.log("✅ Parsed as JSON");
      return normalizeData(parsed!, "json");
    }
  } catch {
    // Not JSON, continue
  }

  // Try pipe-delimited format (PRIORITY - this is what Shopify uses)
  if (text.includes("|")) {
    const parts = text.split("|");
    console.log("✅ Detected pipe-delimited format with", parts.length, "parts");
    parts.forEach((p, i) => console.log(`  Part ${i}:`, p));

    if (parts.length >= 3) {
      parsed = { ...parsePipeDelimited(parts), raw: text };
      console.log("✅ Parsed as pipe-delimited");
      return normalizeData(parsed, "pipe");
    }
  }

  // Try semicolon-delimited format
  if (text.includes(";")) {
    const parts = text.split(";");
    if (parts.length >= 3) {
      parsed = { ...parseSemicolonDelimited(parts), raw: text };
      console.log("✅ Parsed as semicolon-delimited");
      return normalizeData(parsed, "semicolon");
    }
  }

  // Try to extract order number and other patterns
  parsed = { ...extractPatterns(text), raw: text };

  // If we got an order number, it's valid data
  if (parsed.orderNumber) {
    console.log("✅ Parsed using pattern matching");
    return normalizeData(parsed, "pattern");
  }

  // Fallback - return what we found even if partial
  console.log("⚠️ Parsed with partial data using pattern matching");
  return normalizeData(parsed, "pattern");
}

function parsePipeDelimited(parts: string[]): RawParsed {
  return {
    orderNumber: (parts[0] || "").trim(),
    customerName: (parts[1] || "").trim(),
    phone: (parts[2] || "").trim(),
    address: (parts[3] || "").trim(),
    totalPrice: (parts[4] || "").trim(),
    items: (parts[5] || "").trim(),
  };
}

function parseSemicolonDelimited(parts: string[]): RawParsed {
  return {
    orderNumber: parts[0]?.trim() || "",
    customerName: parts[1]?.trim() || "",
    phone: parts[2]?.trim() || "",
    address: parts[3]?.trim() || "",
    totalPrice: parts[4]?.trim() || "",
    items: parts[5]?.trim() || "",
  };
}

function extractPatterns(text: string): RawParsed {
  if (!text || text.length === 0) {
    return {
      orderNumber: "",
      customerName: "",
      phone: "",
      address: "",
      totalPrice: "",
      items: "",
      quantity: "1",
    };
  }

  const lines = text
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l);

  // 1. ORDER NUMBER
  let orderNumber = "";
  for (const line of lines) {
    const match = line.match(/(?:Order\s+)?(\d{4,})\b|([A-Z]+)(\d{3,})/);
    if (match) {
      orderNumber = (match[1] || (match[2]! + match[3]!) || "").toString();
      if (orderNumber && orderNumber.length >= 3) break;
    }
  }

  // 2. PHONE
  let phone = "";
  const phoneMatch = text.match(/\b(\d{10})\b/);
  if (phoneMatch) {
    phone = phoneMatch[1];
  }

  // 3. CUSTOMER NAME
  let customerName = "";
  const custMatch = text.match(
    /(?:Ship\s+to|To)\s+([A-Za-z\s]+?)\s+(?:\d{10}|$)/i
  );
  if (custMatch) {
    customerName = custMatch[1].trim();
  }
  if (!customerName && phone) {
    const beforePhone = text.substring(0, text.indexOf(phone));
    const nameMatch = beforePhone.match(/([A-Za-z]+)\s+\d/);
    if (nameMatch) {
      customerName = nameMatch[1];
    }
  }

  // 4. ADDRESS
  let address = "";
  const addressMatch = text.match(
    /(\d+\s+[A-Za-z\s,.\/\-]+?(?:road|nagar|soc|st|lane|street|colony|sector|near)[\w\s,.\/\-]*)/i
  );
  if (addressMatch) {
    address = addressMatch[1].trim();
  }

  // 5. TOTAL PRICE
  let totalPrice = "";
  const priceMatch = text.match(/Rs\.?\s*(\d+[.,]\d{2}|\d+)/i);
  if (priceMatch) {
    totalPrice = "Rs. " + priceMatch[1];
  }

  // 6. ITEMS
  let items = "";
  let quantity = "1";
  const qtyMatch = text.match(/[Qq]ty[:\s]+(\d+)/);
  if (qtyMatch) {
    quantity = qtyMatch[1];
  }

  const itemMatch = text.match(
    /([A-Z][A-Za-z\s\-:]+?)\s*(?:[-/]\s*[A-Z]{1,3}\s*(?:[-/]\s*[A-Za-z]+)?)?$/m
  );
  if (itemMatch) {
    items = itemMatch[1].trim();
  }

  return {
    orderNumber,
    customerName,
    phone,
    address,
    totalPrice,
    items,
    quantity,
  };
}

function normalizeData(data: RawParsed, format: string): NormalizedData {
  let fullAddress = (data.address || "").trim();

  if (
    data.raw &&
    typeof data.raw === "string" &&
    (!fullAddress || fullAddress.length < 10)
  ) {
    const addressMatch = data.raw.match(
      /Ship to\s+([A-Za-z\s.]+)\s+(\d{10})\s+([\s\S]+?)(?:Order Details|$)/i
    );
    if (addressMatch && addressMatch[3]) {
      fullAddress = addressMatch[3]
        .split("\n")
        .map((l) => l.trim())
        .filter((l) => l && !l.match(/^\d{1,2}$/))
        .join(" ");
    }
  }

  const normalized: NormalizedData = {
    type: detectType(data),
    format,
    raw: (data.raw as string) || String(data),
    platform: detectPlatformFromBarcode(data),
    orderNumber: cleanOrderNumber(data.orderNumber || ""),
    customerName: (data.customerName || "").trim(),
    phone: cleanPhone(data.phone || ""),
    address: fullAddress,
    invoiceNumber: cleanOrderNumber(data.invoiceNumber || ""),
    totalPrice: cleanPrice(data.totalPrice || ""),
    items: extractItems((data.items || data.item || "") as string),
    quantity: parseInt(String(data.quantity || data.qty || "1")) || 1,
  };

  return normalized;
}

function detectPlatformFromBarcode(data: RawParsed): string {
  const rawText = typeof data.raw === "string" ? data.raw : "";
  const platformHint = (data.platform || data.source || "").toString();
  const orderNumber = (data.orderNumber || "").toString();
  const invoiceNumber = (data.invoiceNumber || "").toString();
  const combined =
    `${platformHint} ${rawText} ${orderNumber} ${invoiceNumber}`.toLowerCase();

  if (
    combined.includes("shopdeck") ||
    combined.includes("shopodeck") ||
    combined.includes("shpdck")
  ) {
    return "Shopdeck";
  }

  if (combined.includes("shopify")) {
    return "Shopify";
  }

  if (/^shpdck/i.test(orderNumber)) {
    return "Shopdeck";
  }

  return "Shopify";
}

function detectType(data: RawParsed): string {
  const hasItems = ((data.items || data.item || "") as string).length > 0;
  const hasPrice = (data.totalPrice || data.price || data.total || "")
    .toString()
    .match(/\d/);

  if (hasPrice && !hasItems) return "invoice";
  if (hasItems) return "packing_slip";
  return "order";
}

function cleanOrderNumber(value: string): string {
  if (!value) return "";
  if (/^\d+$/.test(value)) return value.toString();
  return value
    .replace(/^#|^ORDER[:\s]*/i, "")
    .replace(/[^\w\d-]/g, "")
    .trim();
}

function cleanPhone(value: string): string {
  if (!value) return "";
  const match = value.replace(/\D/g, "").match(/\d{10}$/);
  return match ? match[0] : value.replace(/\D/g, "");
}

function cleanPrice(value: string): string {
  if (!value) return "0.00";
  if (value.includes("Rs")) return value;
  const match = value.match(/(\d+[.,]\d{2}|\d+)/);
  if (match) {
    return "Rs. " + match[0].replace(",", ".");
  }
  return "0.00";
}

function extractItems(itemText: string): ParsedItem[] {
  if (!itemText) return [];

  const items: ParsedItem[] = [];
  const itemLines = itemText
    .split(";")
    .map((l) => l.trim())
    .filter((l) => l);

  for (const line of itemLines) {
    if (!line) continue;

    const qtyMatch = line.match(/^(\d+)[x\s]+(.+)$/);
    let name = qtyMatch ? qtyMatch[2].trim() : line;
    let qty = qtyMatch ? parseInt(qtyMatch[1]) : 1;

    const qtyPattern = line.match(/[Qq]ty[:\s]+(\d+)/);
    if (qtyPattern) {
      qty = parseInt(qtyPattern[1]);
      name = line.replace(/[Qq]ty[:\s]+\d+/, "").trim();
    }

    const size = extractSize(name);
    const cleanedName = cleanItemName(name);

    items.push({
      name: cleanedName,
      quantity: qty,
      size,
      raw: line,
    });
  }

  return items.length > 0
    ? items
    : [{ name: itemText, quantity: 1, size: "M", raw: itemText }];
}

function extractSize(text: string): string {
  const sizeMatch = text.match(/\b(XS|XXL|XL|S|M|L)\b/i);
  return sizeMatch ? sizeMatch[1].toUpperCase() : "M";
}

function cleanItemName(text: string): string {
  if (!text) return "";
  return text
    .replace(/\s*[-–]\s*(?:Size\s+)?[A-Z]{1,3}(?:\s*[-/]\s*.*)?$/i, "")
    .replace(/\s*\(.*\)$/, "")
    .trim();
}

interface InventoryItem {
  id: string;
  name: string;
  type: string;
  [key: string]: unknown;
}

export function matchOutfitFromItem(
  parsedItem: ParsedItem | null,
  inventoryItems: InventoryItem[]
): InventoryItem | null {
  if (!parsedItem || !parsedItem.name) return null;

  const outfits = inventoryItems.filter((i) => i.type === "outfit");
  const itemName = parsedItem.name.toLowerCase();

  // Exact name match
  let match = outfits.find((o) => o.name.toLowerCase() === itemName);
  if (match) return match;

  // Substring match
  match = outfits.find(
    (o) =>
      o.name.toLowerCase().includes(itemName) ||
      itemName.includes(o.name.toLowerCase())
  );
  if (match) return match;

  // Fuzzy match by keywords
  const keywords = itemName.split(/[\s\-:]+/).filter((k) => k.length > 2);
  match = outfits.find((o) => {
    const outfitLower = o.name.toLowerCase();
    return keywords.some((k) => outfitLower.includes(k));
  });

  return match || null;
}

const barcodeParserExports = { parseBarcodeData, matchOutfitFromItem };
export default barcodeParserExports;
