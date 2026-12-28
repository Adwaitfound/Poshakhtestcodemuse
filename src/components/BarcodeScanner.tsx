'use client'

import { X } from 'lucide-react'
import ScanCapture, { type ScanHandler } from './ScanCapture'

export default function BarcodeScanner({ visible, onScanned, onClose, batchMode = false, scannedCount = 0 }: {
  visible: boolean
  onScanned: ScanHandler
  onClose: () => void
  batchMode?: boolean
  scannedCount?: number
}) {
  if (!visible) return null
  return (
    <div role="dialog" aria-modal="true" aria-label="Barcode scanner" className="fixed inset-0 z-[80] overflow-y-auto bg-gray-950 p-4 pt-[max(1rem,env(safe-area-inset-top))]">
      <div className="mx-auto max-w-2xl space-y-4">
        <div className="flex items-center justify-between gap-3">
          <div><h3 className="text-lg font-bold text-white">{batchMode ? 'Batch scan' : 'Scan barcode'}</h3>{batchMode && <p className="text-sm text-emerald-200">{scannedCount} accepted</p>}</div>
          <button type="button" aria-label="Close scanner" onClick={onClose} className="flex h-11 w-11 items-center justify-center text-emerald-200"><X className="h-6 w-6" /></button>
        </div>
        <ScanCapture onScanned={onScanned} />
      </div>
    </div>
  )
}