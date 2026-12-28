import { downloadDocument } from './browser-document-output';

export async function downloadLabelSheetPdf(content: string, css: string, pageWidthMm: number, pageHeightMm: number) {
  const frame = document.createElement('iframe');
  frame.title = 'Preparing barcode PDF';
  frame.style.cssText = 'position:fixed;left:-10000px;top:0;width:1000px;height:1000px;border:0;';
  document.body.appendChild(frame);
  try {
    const doc = frame.contentDocument;
    if (!doc) throw new Error('Could not prepare barcode PDF.');
    doc.open();
    doc.write('<!doctype html><html><head></head><body></body></html>');
    doc.close();
    const style = doc.createElement('style');
    style.textContent = css;
    doc.head.appendChild(style);
    doc.body.innerHTML = content;
    await doc.fonts.ready;
    const [{ PDFDocument }, { toBlob }] = await Promise.all([import('pdf-lib'), import('html-to-image')]);
    const pdf = await PDFDocument.create();
    for (const element of Array.from(doc.querySelectorAll<HTMLElement>('.page'))) {
      const blob = await toBlob(element, { backgroundColor: '#ffffff', pixelRatio: 3, skipFonts: true });
      if (!blob) throw new Error('A barcode sheet could not be rendered. Try again.');
      const image = await pdf.embedPng(await blob.arrayBuffer());
      const width = pageWidthMm * 72 / 25.4, height = pageHeightMm * 72 / 25.4;
      pdf.addPage([width, height]).drawImage(image, { x: 0, y: 0, width, height });
    }
    if (!pdf.getPageCount()) throw new Error('No barcode sheets were selected.');
    downloadDocument(new Blob([new Uint8Array(await pdf.save())], { type: 'application/pdf' }), 'Poshakh-barcode-labels.pdf');
  } finally {
    frame.remove();
  }
}
