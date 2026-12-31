'use client'

import React, { useState } from 'react'

/**
 * Visible "Hard Refresh" for staff: clears the app cache (Cache Storage +
 * service workers) and reloads with a cache-busting URL so the newest
 * deployed version loads. It deliberately does NOT clear localStorage,
 * sessionStorage or cookies, so staff stay logged in and saved drafts
 * (stored online / in local storage) are preserved.
 */
export default function HardRefreshButton({ className = '' }: { className?: string }) {
  const [busy, setBusy] = useState(false)

  const hardRefresh = async () => {
    if (busy) return
    // Warn only when a bill on screen has changes that have not autosaved yet.
    const pageText = document.body?.innerText || ''
    const unsaved = pageText.includes('Unsaved changes') || pageText.includes('Changes will autosave')
    if (unsaved && !window.confirm('This bill has changes that have not saved yet. Hard Refresh will reload the app — your login and saved drafts stay, but the last few unsaved changes may be lost. Refresh anyway?')) {
      return
    }
    setBusy(true)
    try {
      const cleanup = (async () => {
        if ('serviceWorker' in navigator) {
          const regs = await navigator.serviceWorker.getRegistrations()
          await Promise.all(regs.map(r => r.unregister()))
        }
        if ('caches' in window) {
          const keys = await caches.keys()
          await Promise.all(keys.map(k => caches.delete(k)))
        }
      })()
      // Never let a stuck cache cleanup block the refresh.
      await Promise.race([cleanup, new Promise(resolve => setTimeout(resolve, 3000))])
    } catch (e) {
      console.error('Hard refresh cleanup error', e)
    }
    const url = new URL(window.location.href)
    url.searchParams.set('_hr', String(Date.now()))
    window.location.replace(url.toString())
  }

  return (
    <button
      type="button"
      onClick={() => void hardRefresh()}
      disabled={busy}
      aria-label="Hard Refresh"
      title="Hard Refresh — clear app cache and reload the latest version. You stay logged in; saved drafts are kept."
      className={`flex h-10 shrink-0 items-center justify-center gap-1.5 rounded-xl bg-amber-500 px-3 text-xs font-extrabold text-emerald-950 shadow hover:bg-amber-400 active:scale-95 transition disabled:opacity-60 ${className}`}
    >
      <svg className={`h-4 w-4 ${busy ? 'animate-spin' : ''}`} fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.5} d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15" />
      </svg>
      {busy ? 'Refreshing…' : 'Hard Refresh'}
    </button>
  )
}
