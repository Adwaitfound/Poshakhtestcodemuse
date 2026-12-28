"use client";

import { useEffect, useId, useRef, type ReactNode } from "react";
import { Shirt, X } from "lucide-react";

type Piece = {
  id: string;
  product: string;
  size?: string;
  platform: string;
  orderNumber?: string;
  image?: string | null;
  selected: boolean;
};

type Props = {
  open: boolean;
  busy: boolean;
  pieces: Piece[];
  onToggle: (id: string) => void;
  onClose: () => void;
  message?: string;
  children: ReactNode;
};

export default function QCSubmissionDialog({ open, busy, pieces, onToggle, onClose, message, children }: Props) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const selectedCount = pieces.filter(piece => piece.selected).length;

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!open || !dialog) return;
    const previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    if (!dialog.open) dialog.showModal();
    return () => {
      dialog.close();
      document.body.style.overflow = previousOverflow;
      if (previousFocus?.isConnected) previousFocus.focus({ preventScroll: true });
    };
  }, [open]);

  return (
    <dialog ref={dialogRef} aria-labelledby={titleId} aria-modal="true"
      onCancel={event => { event.preventDefault(); if (!busy) onClose(); }}
      onKeyDown={event => { if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); if (!busy) onClose(); } }}
      onClick={event => {
        if (busy || event.target !== event.currentTarget) return;
        const bounds = event.currentTarget.getBoundingClientRect();
        if (event.clientX < bounds.left || event.clientX > bounds.right || event.clientY < bounds.top || event.clientY > bounds.bottom) onClose();
      }}
      className="fixed inset-0 m-auto max-h-[85dvh] w-[calc(100%_-_2rem)] max-w-2xl overflow-y-auto rounded-lg border border-gray-700 bg-[#111] p-4 text-white shadow-2xl backdrop:bg-black/80 sm:p-6">
      <div className="mb-4 flex items-start justify-between gap-3">
        <div>
          <h2 id={titleId} className="text-xl font-black">Submit for QC</h2>
          <p className="mt-1 text-sm text-gray-400">{selectedCount} {selectedCount === 1 ? "piece" : "pieces"} selected</p>
        </div>
        <button type="button" disabled={busy} aria-label="Close QC submission" title="Close QC submission" onClick={onClose} className="grid h-9 w-9 shrink-0 place-items-center rounded-lg border border-gray-700 text-gray-300 hover:text-white disabled:opacity-40"><X size={18} /></button>
      </div>
      <fieldset disabled={busy} className="mb-4 max-h-48 min-w-0 space-y-2 overflow-y-auto">
        {pieces.map(piece => (
          <label key={piece.id} className={`flex cursor-pointer items-center gap-3 rounded-lg border p-2 ${piece.selected ? "border-[#cdfc4c]/50 bg-[#cdfc4c]/5" : "border-gray-800"}`}>
            <input type="checkbox" checked={piece.selected} onChange={() => onToggle(piece.id)} aria-label={`${piece.product}, size ${piece.size || "unknown"}, order ${piece.orderNumber || "stock"}`} className="h-4 w-4 shrink-0 accent-[#cdfc4c]" />
            {piece.image ? <img src={piece.image} alt={piece.product} className="h-12 w-10 shrink-0 rounded object-cover object-top" /> : <Shirt size={24} className="shrink-0 text-gray-500" />}
            <span className="min-w-0">
              <span className="block break-words text-sm font-bold">{piece.product} · {piece.size}</span>
              <span className="block break-words text-xs text-gray-400">{piece.platform} · Order {piece.orderNumber || "Stock production"}</span>
            </span>
          </label>
        ))}
      </fieldset>
      {message && <p role="alert" className="mb-4 rounded-lg border border-rose-900 bg-rose-950/30 p-3 text-sm text-rose-200">{message}</p>}
      {open && <fieldset disabled={busy} className="min-w-0 space-y-4">{children}</fieldset>}
    </dialog>
  );
}