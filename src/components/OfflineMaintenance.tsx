'use client'

import { OFFLINE_MAINTENANCE_MESSAGE } from '@/lib/offline-maintenance'

export default function OfflineMaintenance({ onExit, onLogout }: { onExit?: () => void; onLogout?: () => void }) {
  return <main className="flex min-h-screen items-center justify-center bg-gray-950 p-5 text-white">
    <section aria-label="Master Offline paused" className="w-full max-w-lg space-y-4 rounded-2xl border border-emerald-800 bg-emerald-950/30 p-6">
      <h1 className="text-xl font-bold">Master Offline is paused</h1>
      <p role="status" className="text-sm text-emerald-200">{OFFLINE_MAINTENANCE_MESSAGE}</p>
      <p className="text-sm text-emerald-200">Orders, customers, measurements and stock have not been deleted. Offline billing, reports and background refreshes are switched off.</p>
      <div className="flex flex-wrap gap-3">
        {onExit && <button type="button" onClick={onExit} className="min-h-11 rounded-lg bg-lime-400 px-4 font-bold text-emerald-950">Go to Readymade</button>}
        {onLogout && <button type="button" onClick={onLogout} className="min-h-11 rounded-lg border border-emerald-700 px-4 text-emerald-200">Sign out</button>}
      </div>
    </section>
  </main>
}
