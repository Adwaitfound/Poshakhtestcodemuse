async function waitForReceiptImages(element: HTMLElement) {
  await Promise.all(Array.from(element.querySelectorAll('img')).map(async image => {
    if (image.complete) {
      if (!image.naturalWidth) throw new Error('A receipt image could not load. Refresh the bill and try again.');
      return;
    }
    await new Promise<void>((resolve, reject) => {
      const cleanup = () => {
        clearTimeout(timer);
        image.removeEventListener('load', loaded);
        image.removeEventListener('error', failed);
      };
      const loaded = () => { cleanup(); resolve(); };
      const failed = () => { cleanup(); reject(new Error('A receipt image could not load. Refresh the bill and try again.')); };
      const timer = setTimeout(() => { cleanup(); reject(new Error('Receipt images took too long to load. Refresh the bill and try again.')); }, 15_000);
      image.addEventListener('load', loaded, { once: true });
      image.addEventListener('error', failed, { once: true });
    });
  }));
}

export function printOfflineBill(paper: HTMLElement, styles: string, title: string) {
  openDocumentPrintView(title, `${styles}
    .offline-bill-paper { margin: 16px auto; color: #183c30; font-family: Arial, sans-serif; }
    .offline-bill-paper * { box-sizing: border-box; }
    @media print { body > * { display: block !important; } body > .document-print-actions { display: none !important; } }`, paper.outerHTML);
}

async function receiptImage(paper: HTMLElement) {
  await waitForReceiptImages(paper);
  const { toBlob } = await import('html-to-image');
  const width = paper.offsetWidth;
  const height = paper.scrollHeight;
  if (!width || !height) throw new Error('The receipt is not visible. Reopen the bill and try again.');
  const blob = await toBlob(paper, {
    backgroundColor: '#faf8f1',
    pixelRatio: Math.min(2, 16000 / Math.max(width, height), Math.sqrt(12_000_000 / (width * height))),
    skipFonts: true,
    style: { margin: '0', boxShadow: 'none' },
  });
  if (!blob) throw new Error('The bill image could not be created. Reopen the bill and try again.');
  return blob;
}

const filename = (orderNumber: string) => `Poshakh-bill-${orderNumber.replace(/[^a-zA-Z0-9_-]/g, '-') || 'receipt'}`;

export async function saveOfflineBillImage(paper: HTMLElement, orderNumber: string) {
  downloadDocument(await receiptImage(paper), `${filename(orderNumber)}.png`);
}

export async function createOfflineBillJpeg(paper: HTMLElement, orderNumber: string) {
  const bitmap = await createImageBitmap(await receiptImage(paper));
  try {
    const canvas = document.createElement('canvas');
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;
    const context = canvas.getContext('2d');
    if (!context) throw new Error('This browser cannot prepare the bill JPEG.');
    context.fillStyle = '#faf8f1';
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.drawImage(bitmap, 0, 0);
    const blob = await new Promise<Blob>((resolve, reject) => canvas.toBlob(
      result => result && result.type === 'image/jpeg' ? resolve(result) : reject(new Error('The bill JPEG could not be created. Try PDF instead.')),
      'image/jpeg', 0.95,
    ));
    return new File([blob], `${filename(orderNumber)}.jpg`, { type: 'image/jpeg' });
  } finally { bitmap.close(); }
}

export async function saveOfflineBillJpeg(paper: HTMLElement, orderNumber: string) {
  const file = await createOfflineBillJpeg(paper, orderNumber);
  downloadDocument(file, file.name);
}

export async function createOfflineBillPdf(paper: HTMLElement, orderNumber: string) {
  const { PDFDocument } = await import('pdf-lib');
  const bitmap = await createImageBitmap(await receiptImage(paper));
  try {
    const pdf = await PDFDocument.create();
    const pageWidth = 595.28, pageHeight = 841.89, margin = 24;
    const contentWidth = pageWidth - margin * 2;
    const sliceHeight = Math.max(1, Math.floor((pageHeight - margin * 2) * bitmap.width / contentWidth));
    const blocks = Array.from(paper.querySelectorAll<HTMLElement>('.offline-bill-brand, .offline-bill-meta, .offline-bill-customer, .offline-bill-item, .offline-bill-totals, .offline-bill-payment, .offline-bill-footer')).map(element => {
      const rect = element.getBoundingClientRect();
      const origin = paper.getBoundingClientRect().top;
      const scale = bitmap.height / paper.scrollHeight;
      return { top: Math.floor((rect.top - origin) * scale), bottom: Math.ceil((rect.bottom - origin) * scale) };
    });
    for (let top = 0; top < bitmap.height;) {
      let end = Math.min(top + sliceHeight, bitmap.height);
      const crossing = blocks.find(block => block.top > top && block.top < end && block.bottom > end && block.bottom - block.top <= sliceHeight);
      if (crossing) end = crossing.top;
      const height = end - top;
      const canvas = document.createElement('canvas');
      canvas.width = bitmap.width;
      canvas.height = height;
      const context = canvas.getContext('2d');
      if (!context) throw new Error('This browser cannot prepare the bill PDF.');
      context.drawImage(bitmap, 0, top, bitmap.width, height, 0, 0, bitmap.width, height);
      const image = await pdf.embedPng(canvas.toDataURL('image/png'));
      const page = pdf.addPage([pageWidth, pageHeight]);
      const drawnHeight = height * contentWidth / bitmap.width;
      page.drawImage(image, { x: margin, y: pageHeight - margin - drawnHeight, width: contentWidth, height: drawnHeight });
      top = end;
    }
    return new File([new Uint8Array(await pdf.save())], `${filename(orderNumber)}.pdf`, { type: 'application/pdf' });
  } finally {
    bitmap.close();
  }
}
export async function saveOfflineBillPdf(paper: HTMLElement, orderNumber: string) {
  downloadDocument(await createOfflineBillPdf(paper, orderNumber), `${filename(orderNumber)}.pdf`);
}
import { downloadDocument, openDocumentPrintView } from './browser-document-output';

import { billItemLabel, type OfflineBill } from './offline-bill';

// Native-text bill PDF for combined packets: rasterising the receipt through
// html-to-image drops text on iOS Safari (same failure as drawing copies).
export async function createNativeBillPdf(order: OfflineBill, money: (value: number) => string, options: { hidePayment?: boolean; totalLabel?: string; noteLines?: string[] } = {}): Promise<File> {
  const { PDFDocument, StandardFonts, rgb } = await import('pdf-lib');
  const pdf = await PDFDocument.create();
  pdf.setTitle(`Poshakh bill ${order.orderNumber}`);
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  const ink = rgb(0.09, 0.24, 0.17), muted = rgb(0.33, 0.42, 0.36), line = rgb(0.19, 0.37, 0.27);
  const clean = (value: string) => value.replace(/₹/g, 'Rs. ').replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/[–—]/g, '-').split('').map(ch => ch === '\n' || ch.charCodeAt(0) <= 255 ? ch : '?').join('');
  const W = 595.28, H = 841.89, margin = 48, contentW = W - margin * 2;
  let page = pdf.addPage([W, H]);
  let y = margin;
  const text = (value: string, x: number, size: number, f: typeof font = font, color = ink) => page.drawText(clean(value), { x, y: H - y - size, size, font: f, color });
  const right = (value: string, size: number, f: typeof font = font) => text(value, W - margin - f.widthOfTextAtSize(clean(value), size), size, f);
  const centered = (value: string, size: number, f: typeof font = bold) => text(value, Math.max(margin, (W - f.widthOfTextAtSize(clean(value), size)) / 2), size, f);
  const wrap = (value: string, f: typeof font, size: number, maxWidth: number): string[] => {
    const out: string[] = [];
    for (const raw of clean(value).split('\n')) {
      let current = '';
      for (const word of raw.split(/\s+/).filter(Boolean)) {
        const next = current ? `${current} ${word}` : word;
        if (f.widthOfTextAtSize(next, size) <= maxWidth) current = next;
        else { if (current) out.push(current); current = word; }
      }
      out.push(current);
    }
    return out;
  };
  const ensure = (needed: number) => { if (y + needed > H - margin) { page = pdf.addPage([W, H]); y = margin; } };
  centered('POSHAKH', 30); y += 42;
  centered(order.storeName || `Poshakh ${(order.storeId || 'fc').toUpperCase()} Offline`, 10, font); y += 26;
  page.drawLine({ start: { x: margin, y: H - y }, end: { x: W - margin, y: H - y }, thickness: 1, color: line }); y += 18;
  text(order.combinedFrom ? 'Combined receipt - products + tailoring' : order.billKind === 'tailoring' ? 'Tailoring receipt' : 'Sales receipt', margin, 10, bold, muted); y += 18;
  text(order.orderNumber, margin, 16, bold); y += 24;
  if (order.orderDate) { text(`Order date: ${new Date(`${order.orderDate}T12:00:00+05:30`).toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'medium' })}`, margin, 11, font, muted); y += 18; }
  text('Prepared for', margin, 9, bold, muted); y += 16;
  wrap(order.customerName || '', bold, 16, contentW).forEach(row => { text(row, margin, 16, bold); y += 21; });
  const phone = order.phone || order.customerPhone;
  if (phone) { text(phone, margin, 11, font, muted); y += 18; }
  y += 8;
  page.drawLine({ start: { x: margin, y: H - y }, end: { x: W - margin, y: H - y }, thickness: 0.7, color: line }); y += 16;
  text('YOUR SELECTION', margin, 9, bold, muted); right('AMOUNT', 9, bold); y += 20;
  for (const item of order.items || []) {
    const label = `${billItemLabel(item)}${item.size && item.size !== 'quantity' ? ` (${item.size})` : ''}`;
    const rows = wrap(label, font, 12, contentW - 130);
    ensure(rows.length * 16 + 34);
    if (item.group) { text(item.group.toUpperCase(), margin, 9, bold, muted); y += 15; }
    rows.forEach(row => { text(row, margin, 12); y += 16; });
    right(money(Number(item.price) * Number(item.qty)), 13, bold);
    text(`${item.qty}${item.unitType === 'fabric_roll' ? ' m' : item.lineType === 'service' ? ' service' : ' pcs'} x ${money(Number(item.price))}`, margin, 10, font, muted); y += 16;
    if (item.barcodes?.length) { text(`Barcode: ${item.barcodes.join(', ')}`, margin, 9, font, muted); y += 14; }
    y += 8;
    page.drawLine({ start: { x: margin, y: H - y }, end: { x: W - margin, y: H - y }, thickness: 0.4, color: rgb(0.85, 0.88, 0.83) }); y += 14;
  }
  const total = Number(order.totalBill ?? order.totalAmount ?? 0);
  const paid = Number(order.advancePaid ?? order.paidAmount ?? 0);
  const balance = order.status === 'Cancelled' ? 0 : Math.max(0, Math.round((total - paid) * 100) / 100);
  ensure(150);
  if (Number(order.discountTotal) > 0) { text('Discount', margin, 12); right(`-${money(Number(order.discountTotal))}`, 12); y += 20; }
  for (const part of order.combinedFrom || []) { text(`${part.billKind === 'tailoring' ? 'Tailoring' : 'Products'} - ${part.orderNumber}`, margin, 12); right(money(part.total), 12); y += 20; }
  text(options.totalLabel || 'Total bill', margin, 20, bold); right(money(total), 20, bold); y += 32;
  if (!options.hidePayment) {
    text('Amount paid', margin, 13); right(money(paid), 13); y += 22;
    text('Balance due', margin, 13, bold); right(money(balance), 13, bold); y += 28;
    text(`Payment method: ${order.paymentMode || 'Not recorded'}`, margin, 11, font, muted); y += 30;
  } else {
    text('Payment is recorded on the combined bill for this order.', margin, 11, font, muted); y += 30;
  }
  for (const note of options.noteLines || []) { ensure(20); wrap(note, font, 11, contentW).forEach(row => { text(row, margin, 11, font, muted); y += 16; }); }
  if (options.noteLines?.length) y += 8;
  centered('Thank you for choosing Poshakh.', 14); y += 24;
  centered('Phone: 8484820051  |  contact@poshakhfabrics.com  |  www.poshakhfabrics.com', 10, font); y += 18;
  centered('Poshakh - A Legacy of Fabric', 9, bold);
  // Internal order/bill notes are deliberately excluded from every copy.
  return new File([new Uint8Array(await pdf.save())], `${filename(order.orderNumber)}.pdf`, { type: 'application/pdf' });
}

export async function mergePdfFiles(files: File[], name: string): Promise<File> {
  const { PDFDocument } = await import('pdf-lib');
  const merged = await PDFDocument.create();
  merged.setTitle(name.replace(/\.pdf$/i, ''));
  for (const file of files) {
    const source = await PDFDocument.load(await file.arrayBuffer());
    const pages = await merged.copyPages(source, source.getPageIndices());
    pages.forEach(page => merged.addPage(page));
  }
  return new File([new Uint8Array(await merged.save())], name, { type: 'application/pdf' });
}
