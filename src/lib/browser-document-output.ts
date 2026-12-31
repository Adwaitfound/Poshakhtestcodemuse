export function downloadDocument(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  try {
    link.click();
  } finally {
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
  }
}

export function openDocumentPrintView(title: string, css: string, content: string) {
  // Open during the click gesture; mobile browsers may block async/hidden-frame printing.
  const view = window.open('', '_blank');
  if (!view) throw new Error('The print view was blocked. Allow pop-ups for this app or use Download PDF instead.');
  const doc = view.document;
  doc.open();
  doc.write('<!doctype html><html><head></head><body></body></html>');
  doc.close();
  doc.title = title;
  const viewport = doc.createElement('meta');
  viewport.name = 'viewport';
  viewport.content = 'width=device-width, initial-scale=1';
  doc.head.appendChild(viewport);
  const style = doc.createElement('style');
  style.textContent = `${css}
    .document-print-actions { position: sticky; top: 0; z-index: 1000; padding: 12px; background: #102e23; color: white; font: 14px Arial,sans-serif; }
    .document-print-actions button { padding: 12px 20px; margin-right: 12px; cursor: pointer; }
    @media print { .document-print-actions { display: none !important; } }`;
  doc.head.appendChild(style);
  const controls = doc.createElement('div');
  controls.className = 'document-print-actions';
  const button = doc.createElement('button');
  button.type = 'button';
  button.textContent = 'Print / Save PDF';
  button.onclick = () => {
    const images = Array.from(doc.images);
    if (images.some(image => !image.complete)) {
      hint.textContent = 'Images are still loading. Wait a moment, then tap Print again.';
      return;
    }
    if (images.some(image => !image.naturalWidth)) {
      hint.textContent = 'An image could not load. Close this view, refresh the app and try again.';
      return;
    }
    try { view.print(); }
    catch (error) { hint.textContent = error instanceof Error ? error.message : 'Printing is unavailable. Return to the app and use Download PDF.'; }
  };
  const close = doc.createElement('button');
  close.type = 'button';
  close.textContent = '✕ Close / Back';
  close.setAttribute('aria-label', 'Close print preview and return to the app');
  close.style.cssText = 'float:right;background:#fff;color:#102e23;border:0;border-radius:8px;font-weight:700;font-size:15px;';
  close.onclick = () => {
    try { view.close(); } catch { /* ignore */ }
    if (!view.closed) hint.textContent = 'Use the browser back button or close this tab to return to the app. Your bill and drafts are unchanged.';
  };
  const hint = doc.createElement('p');
  hint.textContent = 'Tap Print to choose a printer. If your browser does not offer printing, return to the app and use Download PDF, then open the file in your PDF app to print or share.';
  controls.append(close, button, hint);
  doc.body.appendChild(controls);
  const documentContent = doc.createElement('div');
  documentContent.innerHTML = content;
  doc.body.appendChild(documentContent);
  doc.querySelectorAll('img').forEach(image => { image.loading = 'eager'; });
}
