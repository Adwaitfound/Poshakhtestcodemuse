/**
 * Parser for Shopdeck packing slip OCR text
 * Extracts structured data from OCR-scanned packing slip images
 */

interface ExtractedData {
  orderId: string;
  customerName: string;
  phone: string;
  shippingAddress: string;
  city: string;
  postalCode: string;
  state: string;
  productName: string;
  productCode: string;
  skuId: string;
  size: string;
  quantity: number;
  totalPrice: string;
  outfitId: string;
}

interface InventoryItem {
  id: string;
  name?: string;
  skuId?: string;
  [key: string]: unknown;
}

export function parseShopdeckSlip(
  ocrText: string,
  inventoryItems: InventoryItem[] = []
): ExtractedData {
  if (!ocrText) {
    throw new Error("No OCR text provided");
  }

  const text = ocrText.trim();
  const extracted: ExtractedData = {
    orderId: "",
    customerName: "",
    phone: "",
    shippingAddress: "",
    city: "",
    postalCode: "",
    state: "",
    productName: "",
    productCode: "",
    skuId: "",
    size: "",
    quantity: 1,
    totalPrice: "",
    outfitId: "",
  };

  // Extract Order ID
  const orderIdMatch = text.match(/Order\s*Id[:\s]+([A-Z0-9\-\s]+)/i);
  if (orderIdMatch) {
    extracted.orderId = orderIdMatch[1].replace(/\s+/g, "").trim();
  }
  if (!extracted.orderId) {
    const orderIdLine = text
      .split("\n")
      .map((line) => line.trim())
      .find((line) => /Order\s*Id/i.test(line));
    if (orderIdLine) {
      const parts = orderIdLine.split(":");
      const candidate = (parts[1] || parts[0]).replace(/\s+/g, "").trim();
      if (candidate) {
        extracted.orderId = candidate;
      }
    }
  }
  if (!extracted.orderId) {
    const nsMatch = text.match(/NS[0-9A-Z]{6,}/i);
    if (nsMatch) {
      extracted.orderId = nsMatch[0].trim();
    }
  }

  // Extract Recipient/Customer Name
  const toSectionMatch = text.match(/To:\s*\n([^\n]+)/i);
  if (toSectionMatch) {
    extracted.customerName = toSectionMatch[1].trim();
  }

  // Extract Shipping Address
  const addressMatch = text.match(
    /To:\s*\n[^\n]+\n([\s\S]*?)(?=AWB:|Dimensions:|PREPAID|NOTE:)/i
  );
  if (addressMatch) {
    let address = addressMatch[1].trim();
    address = address
      .split("\n")
      .filter(
        (line) => line.trim() && !line.match(/^\d+\*|KG|CM|Code:/)
      )
      .join(", ");
    const postalMatch = address.match(/(\d{6})/);
    if (postalMatch) {
      extracted.postalCode = postalMatch[1];
      extracted.shippingAddress = address
        .replace(postalMatch[1], "")
        .trim();
    } else {
      extracted.shippingAddress = address;
    }
  }

  // Extract City and State
  const cityStateMatch = text.match(
    /(Mumbai|Bangalore|Delhi|Hyderabad|[A-Za-z\s]+),\s*(Maharashtra|Karnataka|Delhi|Telangana|[A-Za-z\s]+)/i
  );
  if (cityStateMatch) {
    extracted.city = cityStateMatch[1].trim();
    extracted.state = cityStateMatch[2].trim();
  }

  // Extract SKU ID
  const skuMatch = text.match(/SKU\s*(?:ID)?[:\s|_]*([A-Za-z0-9\-]+)/i);
  if (skuMatch) {
    const sku = skuMatch[1].trim();
    if (sku.length > 1 || sku.match(/[a-z]/i)) {
      extracted.skuId = sku;
    }
  }

  if (!extracted.skuId) {
    const tableArea = text.split("NOTE:")[0];
    const skuPatterns = tableArea.match(
      /\b([a-zA-Z0-9]{6,})\s*(\d+)?\s*(?:\d+\s*)?$/gm
    );
    if (skuPatterns && skuPatterns.length > 0) {
      for (const pattern of skuPatterns) {
        if (pattern.match(/[a-zA-Z]/)) {
          extracted.skuId = pattern.split(/\s+/)[0];
          break;
        }
      }
    }
  }

  // Extract Quantity
  const qtyMatch = text.match(/Qty[:\s|_]*(\d+)/i);
  if (qtyMatch) {
    extracted.quantity = parseInt(qtyMatch[1]) || 1;
  }

  const normalizeSize = (rawValue: string | number | undefined): string => {
    const cleaned = String(rawValue || "")
      .toUpperCase()
      .replace(/[^A-Z]/g, "");
    const match = cleaned.match(/XXXL|XXL|XL|XS|S|M|L/);
    return match ? match[0] : "";
  };

  // Extract Size
  let sizeMatch = text.match(/Size\s*[:\s]*([A-Z]{1,4})/i);
  if (!sizeMatch) {
    sizeMatch = text.match(/\d+\s*x\s*Size\s*([A-Z]{1,4})/i);
  }
  if (!sizeMatch && extracted.productName) {
    sizeMatch = extracted.productName.match(
      /\b(XXXL|XXL|XL|XS|S|M|L)\b/i
    );
  }
  if (!sizeMatch && extracted.skuId) {
    sizeMatch = extracted.skuId.match(
      /(?:^|[-_\s])(XXXL|XXL|XL|XS|S|M|L)(?:$|[-_\s])/i
    );
  }
  if (sizeMatch) {
    extracted.size = normalizeSize(sizeMatch[1]);
  }

  // Extract Total Price
  let priceMatch = text.match(/Total\s*Price[:\s|]*(\d+)/i);
  if (!priceMatch) {
    priceMatch = text.match(/Price[:\s|]*(\d+)/i);
  }
  if (!priceMatch) {
    const tableRow = text.match(
      /Halter[^\n]+(Midnight|midnight)[^\n]+(\d{3,})/i
    );
    if (tableRow && tableRow[2]) {
      extracted.totalPrice = `Rs. ${tableRow[2]}`;
    }
  }
  if (priceMatch && !extracted.totalPrice) {
    extracted.totalPrice = `Rs. ${priceMatch[1]}`;
  }

  // Extract Product Name
  const productNameMatch = text.match(/(Halter[^\n]*\([^)]+\))/i);
  if (productNameMatch) {
    extracted.productName = productNameMatch[1].trim();
  } else {
    const nameMatch = text.match(/Product\s*Name[:\s|]*([^\n|]+)/i);
    if (nameMatch) {
      extracted.productName = nameMatch[1].trim();
    }
  }

  // Extract Product Code
  const productCodeMatch = text.match(/(shopify[_\s][\d\s]+)/i);
  if (productCodeMatch) {
    extracted.productCode = productCodeMatch[1]
      .trim()
      .replace(/\s+/g, "_");
  }

  // Match SKU with inventory items
  if (extracted.skuId && inventoryItems.length > 0) {
    const matchedOutfit = inventoryItems.find(
      (item) =>
        item.skuId &&
        item.skuId.toLowerCase() === extracted.skuId.toLowerCase()
    );
    if (matchedOutfit) {
      extracted.outfitId = matchedOutfit.id;
      if (matchedOutfit.name) {
        extracted.productName = matchedOutfit.name;
      }
    }
  }

  return extracted;
}

export function validateExtractedData(data: ExtractedData): {
  isValid: boolean;
  errors: string[];
} {
  const errors: string[] = [];

  if (!data.orderId) errors.push("Order ID not found");
  if (!data.customerName) errors.push("Customer Name not found");
  if (!data.skuId) errors.push("SKU ID not found");
  if (!data.productName) errors.push("Product Name not found");
  if (!data.size) errors.push("Size not found");
  if (!data.quantity || data.quantity < 1)
    errors.push("Valid quantity not found");

  return {
    isValid: errors.length === 0,
    errors,
  };
}

export function formatExtractedPreview(data: ExtractedData): string {
  return `
    <div class="space-y-2 text-sm">
      <p><strong>Order ID:</strong> ${data.orderId || "—"}</p>
      <p><strong>Product:</strong> ${data.productName || "—"}</p>
      <p><strong>SKU:</strong> ${data.skuId || "—"}</p>
      <p><strong>Quantity:</strong> ${data.quantity || "—"}</p>
      <p><strong>Price:</strong> ${data.totalPrice || "—"}</p>
    </div>
  `;
}

export function splitMultipleSlips(ocrText: string): string[] {
  const slips = ocrText.split(/Order\s*Id[:\s]+/i);

  return slips.slice(1).map((slip) => {
    const lines = slip.split("\n");
    const orderId = lines[0].trim().split(/[\s\n]/)[0];
    return `Order Id: ${orderId}\n${slip}`;
  });
}

const parseShopdeckSlipExports = {
  parseShopdeckSlip,
  validateExtractedData,
  formatExtractedPreview,
  splitMultipleSlips,
};
export default parseShopdeckSlipExports;
