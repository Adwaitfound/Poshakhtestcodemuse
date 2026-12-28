/**
 * PDF Order Parser
 * Extracts order data from Amazon, Shopify & Shopdeck invoice PDFs
 * Uses pdfjs-dist for client-side text extraction (no server needed)
 */

export interface ParsedPDFOrder {
  orderNumber: string
  customerName: string
  platform: 'Amazon' | 'Shopify' | 'Shopdeck' | 'Other'
  sellingPrice: string
  sku: string
  productName: string
  awb: string
  invoiceNumber: string
  address: string
  city: string
  state: string
  raw: string
}

// ── Extract all text from a PDF File ──────────────────────────────────────────
export async function extractTextFromPDF(file: File): Promise<string> {
  const pdfjsLib = await import('pdfjs-dist')
  // Use local worker copy to avoid CDN failures
  pdfjsLib.GlobalWorkerOptions.workerSrc = '/pdf.worker.min.mjs'

  const arrayBuffer = await file.arrayBuffer()
  const pdf = await pdfjsLib.getDocument({ data: arrayBuffer }).promise
  let text = ''
  for (let i = 1; i <= pdf.numPages; i++) {
    const page = await pdf.getPage(i)
    const content = await page.getTextContent()
    const pageText = content.items
      .map((item: { str?: string }) => item.str ?? '')
      .join(' ')
    text += pageText + '\n'
  }
  return text
}

// ── Main parser ───────────────────────────────────────────────────────────────
export function parsePDFText(text: string): ParsedPDFOrder {
  const result: ParsedPDFOrder = {
    orderNumber: '',
    customerName: '',
    platform: 'Other',
    sellingPrice: '',
    sku: '',
    productName: '',
    awb: '',
    invoiceNumber: '',
    address: '',
    city: '',
    state: '',
    raw: text,
  }

  // ── Platform detection ─────────────────────────────────────────────────────
  if (/amazon\.in|ATSPL|ASSPL|ARIPL/i.test(text)) {
    result.platform = 'Amazon'
  } else if (/shopdeck/i.test(text)) {
    result.platform = 'Shopdeck'
  } else if (/shopify/i.test(text)) {
    result.platform = 'Shopify'
  }

  // ── Order Number ───────────────────────────────────────────────────────────
  if (result.platform === 'Amazon') {
    const m = text.match(/Order\s+(?:Number|Id|No\.?)\s*[:\–\-]\s*([\d]{3}[-–]\d{7}[-–]\d{7})/i)
    if (m) result.orderNumber = m[1].replace(/–/g, '-')
    if (!result.orderNumber) {
      const m2 = text.match(/(\d{3}[-–]\d{7}[-–]\d{7})/)
      if (m2) result.orderNumber = m2[1].replace(/–/g, '-')
    }
  } else if (result.platform === 'Shopdeck') {
    const m = text.match(/Order\s*(?:Id|Number)\s*[:\s]+([A-Z0-9\-]{6,})/i)
    if (m) result.orderNumber = m[1].trim()
    if (!result.orderNumber) {
      const m2 = text.match(/NS[0-9A-Z]{6,}/i)
      if (m2) result.orderNumber = m2[0].trim()
    }
  } else {
    const m = text.match(/Order\s*(?:Number|Id|#)\s*[:\s#]*([\w\-]{3,20})/i)
    if (m) result.orderNumber = m[1].trim()
  }

  // ── Invoice Number (e.g. IN-22) ────────────────────────────────────────────
  const invNumMatch = text.match(/Invoice\s+Number\s*[:\s]+([\w\-]+)/i)
  if (invNumMatch) result.invoiceNumber = invNumMatch[1].trim()

  // ── Customer Name ──────────────────────────────────────────────────────────
  // For Amazon: use Billing Address name — that's the buyer who placed the order.
  // Format: "Billing Address : Firstname Lastname 205, ..." (name ends before first digit/comma)
  if (result.platform === 'Amazon') {
    const billMatch = text.match(/Billing\s+Address\s*[:\s]+([A-Za-z][A-Za-z\s\.]{1,40}?)(?=\s*[\d,])/i)
    if (billMatch) result.customerName = billMatch[1].trim().replace(/\s+/g, ' ')
  }
  // Fallback: Shipping Address first line name
  if (!result.customerName) {
    const shipAddrMatch = text.match(/Shipping\s+Address\s*[:\s]+([A-Za-z][A-Za-z\s\.]{2,40}?)(?=\s+\d|\s+[A-Z]{2,}(?:,|\s))/i)
    if (shipAddrMatch) result.customerName = shipAddrMatch[1].trim().replace(/\s+/g, ' ')
  }
  // Fallback: "Ship To:" label on shipping label page
  if (!result.customerName) {
    const shipToMatch = text.match(/Ship\s+To\s*[:\s]+([A-Za-z][A-Za-z\s\.]{2,35}?)(?=\s*\n|\s*\d|,)/i)
    if (shipToMatch) result.customerName = shipToMatch[1].trim()
  }

  // ── Selling Price ──────────────────────────────────────────────────────────
  // Amazon: "Invoice Value: 999.00" — most reliable, return as plain number
  const invValMatch = text.match(/Invoice\s+Value\s*[:\s]+([0-9,]+\.?\d*)/i)
  if (invValMatch) {
    result.sellingPrice = invValMatch[1].replace(/,/g, '').replace(/\.00$/, '')
  }
  if (!result.sellingPrice) {
    // Fallback: last ₹NNN or Rs.NNN in the text
    const prices = [...text.matchAll(/(?:₹|Rs\.?\s*)(\d[\d,]*\.?\d*)/gi)]
    if (prices.length) {
      const last = prices[prices.length - 1]
      result.sellingPrice = last[1].replace(/,/g, '').replace(/\.00$/, '')
    }
  }

  // ── SKU ────────────────────────────────────────────────────────────────────
  // Amazon: ( KURT-HLTR-RED_S ) in product description
  const skuMatch = text.match(/\(\s*([A-Z0-9][A-Z0-9\-_]{3,30})\s*\)/)
  if (skuMatch) result.sku = skuMatch[1].trim()

  // ── Product Name ───────────────────────────────────────────────────────────
  const prodMatch = text.match(/(?:^|\s)1\s+(poshakh\s[\w\W]{10,120}?)(?=HSN|₹|\n\n)/im)
  if (prodMatch) {
    result.productName = prodMatch[1].trim().replace(/\s+/g, ' ').slice(0, 100)
  }
  if (!result.productName && result.sku) {
    result.productName = result.sku
  }

  // ── AWB / Tracking ─────────────────────────────────────────────────────────
  const awbMatch = text.match(/AWB\s+([\d]{8,20})/i)
  if (awbMatch) result.awb = awbMatch[1]

  // ── Shipping Address + City + State ───────────────────────────────────────
  // Extract the full shipping address block (stop before "IN State/UT" or "Place of")
  const shipBlockMatch = text.match(/Shipping\s+Address\s*[:\s]+([\s\S]{10,300}?)(?=IN\s+State|State\/UT\s+Code|Place\s+of\s+supply|Sold\s+on|For\s+POSHAKH)/i)
  if (shipBlockMatch) {
    let block = shipBlockMatch[1].replace(/\s+/g, ' ').trim()
    // Remove trailing "IN" country code
    block = block.replace(/\s+IN\s*$/, '').trim()

    // Extract 6-digit pincode
    const pincodeMatch = block.match(/\b(\d{6})\b/)
    if (pincodeMatch) {
      // State is typically the all-caps word(s) immediately before the pincode
      const beforePincode = block.slice(0, block.indexOf(pincodeMatch[1])).trim()
      // Remove trailing comma/space from beforePincode and get last capitalized segment
      const stateMatch = beforePincode.match(/,\s*([A-Z][A-Z\s]+?)\s*,?\s*$/)
      if (stateMatch) result.state = stateMatch[1].trim()
      // City is the segment before state
      if (result.state) {
        const beforeState = beforePincode.slice(0, beforePincode.lastIndexOf(result.state)).replace(/,\s*$/, '').trim()
        const cityMatch = beforeState.match(/,\s*([^,]{2,30})\s*$/)
        if (cityMatch) result.city = cityMatch[1].trim()
      }
    }

    // Strip leading name(s) from address block for the address field
    // Names are purely alphabetic lines; address starts when we see digits or known street keywords
    // Heuristic: skip first 1-2 "words only" segments (names) before the actual street
    const nameRemoved = block.replace(/^(?:[A-Za-z][A-Za-z\s\.]{2,35}?(?=\s+[A-Za-z][A-Za-z\s\.]{2,35}?\s+\d|\s+\d|\s*,\s*\d|\s*,\s*[A-Za-z]{2,})\s*)+/, '')
    result.address = (nameRemoved || block).trim()
  }

  return result
}

// ── One-shot: file → parsed order ─────────────────────────────────────────────
export async function parseOrderPDF(file: File): Promise<ParsedPDFOrder> {
  const text = await extractTextFromPDF(file)
  return parsePDFText(text)
}
