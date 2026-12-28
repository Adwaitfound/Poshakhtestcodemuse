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
