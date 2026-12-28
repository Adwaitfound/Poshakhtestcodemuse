/**
 * Shopdeck QR Code Generator
 * Generates pipe-delimited QR codes from Shopdeck packing slips
 * Format matches Shopify's pipe-delimited packing slip standard
 */

interface ShopdeckOrder {
  orderId: string;
  customerName: string;
  shippingAddress?: string;
  postalCode?: string;
  productName?: string;
  productCode?: string;
  skuId?: string;
  quantity?: number;
  totalPrice?: string;
  phone?: string;
  city?: string;
  state?: string;
}

export function generateShopdeckQRData(shopdeckOrder: ShopdeckOrder): string {
  if (!shopdeckOrder) {
    throw new Error("Shopdeck order data is required");
  }

  const {
    orderId = "",
    customerName = "",
    shippingAddress = "",
    postalCode = "",
    productName = "",
    skuId = "",
    quantity = 1,
    totalPrice = "",
    phone = "",
    city = "",
    state = "",
  } = shopdeckOrder;

  if (!orderId || !customerName) {
    throw new Error("Order ID and customer name are required");
  }

  const formattedPrice = totalPrice
    ? totalPrice.replace(/Rs\.\s*/, "Rs. ")
    : "Rs. 0";

  let fullAddress = shippingAddress || "";
  if (city) fullAddress += `, ${city}`;
  if (postalCode) fullAddress += ` - ${postalCode}`;
  if (state) fullAddress += `, ${state}`;

  let itemString = productName || "";
  if (skuId) {
    itemString += ` (SKU: ${skuId})`;
  }

  const qrData = [
    orderId,
    customerName,
    phone || "0000000000",
    fullAddress,
    formattedPrice,
    `${quantity}x ${itemString}`,
  ].join("|");

  console.log("📱 Generated Shopdeck QR data:", qrData);
  return qrData;
}

export function createShopdeckOrder(params: {
  orderId: string;
  customerName: string;
  shippingAddress?: string;
  postalCode?: string;
  productName?: string;
  productCode?: string;
  skuId?: string;
  quantity?: number;
  totalPrice?: string;
  phone?: string;
  city?: string;
  state?: string;
}): ShopdeckOrder {
  return {
    orderId: params.orderId,
    customerName: params.customerName,
    shippingAddress: params.shippingAddress,
    postalCode: params.postalCode,
    productName: params.productName,
    productCode: params.productCode,
    skuId: params.skuId,
    quantity: parseInt(String(params.quantity)) || 1,
    totalPrice: params.totalPrice,
    phone: params.phone || "",
    city: params.city || "",
    state: params.state || "Telangana",
  };
}

export function getQRGenerationUrl(
  data: string,
  service: string = "qr-server"
): string {
  const encodedData = encodeURIComponent(data);

  switch (service) {
    case "qr-server":
      return `https://api.qrserver.com/v1/create-qr-code/?size=300x300&data=${encodedData}`;
    case "uii-api":
      return `https://api.uii.io/v1/qr?content=${encodedData}&size=300`;
    case "qr-code-generator":
      return `https://api.qr-server.com/v1/create-qr-code/?size=300x300&data=${encodedData}`;
    default:
      return `https://api.qrserver.com/v1/create-qr-code/?size=300x300&data=${encodedData}`;
  }
}

export function generateShopdeckQRUrl(shopdeckOrder: ShopdeckOrder): string {
  try {
    const qrData = generateShopdeckQRData(shopdeckOrder);
    return getQRGenerationUrl(qrData);
  } catch (error) {
    console.error("Error generating QR URL:", error);
    throw error;
  }
}

export const EXAMPLE_SHOPDECK_ORDER: ShopdeckOrder = {
  orderId: "NS0A179F4F82A8AA8B",
  customerName: "Pattabiraman chandramouli",
  shippingAddress:
    "Plot no 20 and 21 sanjeevitha nagar colony, behind tarband hanuman temple",
  city: "Hyderabad",
  state: "Telangana",
  postalCode: "500009",
  productName:
    "Halter Neck Racerback Dress with Pockets (L) (MidnightBloom)",
  productCode: "shopify_5206929732",
  skuId: "9OUf5HR",
  quantity: 1,
  totalPrice: "Rs. 1280",
  phone: "9876543210",
};

const shopdeckQRGeneratorExports = {
  generateShopdeckQRData,
  createShopdeckOrder,
  getQRGenerationUrl,
  generateShopdeckQRUrl,
  EXAMPLE_SHOPDECK_ORDER,
};
export default shopdeckQRGeneratorExports;
