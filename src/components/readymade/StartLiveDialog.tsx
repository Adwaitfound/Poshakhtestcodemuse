'use client'

import { useEffect, useState } from 'react'
import { createUuid } from '@/lib/create-uuid'
import type { LiveStartGroup } from '@/lib/tailor-live-start'
import { X } from 'lucide-react'

type CatalogItem = {
  id?: unknown
  name?: unknown
  type?: unknown
  parentFabricId?: unknown
  lengthRequiredPerOutfit?: unknown
  currentLength?: unknown
}

export default function StartLiveDialog({
  groups,
  catalog,
  tailors,
  initialTailor,
  isAdmin,
  onClose,
  onStarted,
}: {
  groups: LiveStartGroup[]
  catalog: unknown[]
  tailors: string[]
  initialTailor: string
  isAdmin: boolean
  onClose: () => void
  onStarted: () => void
}) {
  const [requestId] = useState(() => createUuid())
  const [liveCatalog, setLiveCatalog] = useState(catalog)
  const [tailor, setTailor] = useState(initialTailor)
  const [metres, setMetres] = useState<Record<string, string>>({})
  const [fabricChoice, setFabricChoice] = useState<Record<string, string>>({})
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [catalogLoaded, setCatalogLoaded] = useState(false)
  useEffect(() => {
    let active = true
    fetch('/api/readymade/tailor/inventory', { credentials: 'include', cache: 'no-store' })
      .then(async response => {
        const result = await response.json().catch(() => ({}))
        if (!response.ok) throw new Error(result.error || 'Could not load fabric availability')
        if (active && Array.isArray(result.catalog)) { setLiveCatalog(result.catalog); setCatalogLoaded(true) }
      })
      .catch(failure => { if (active) setError((failure as Error).message) })
    return () => { active = false }
  }, [])
  const items = liveCatalog.filter((item): item is CatalogItem => Boolean(item) && typeof item === 'object' && !Array.isArray(item))
  const fabrics = items.filter(item => item.type === 'fabric')
  const measurements = groups.map(group => {
    const outfit = items.find(item => String(item.id || '') === group.productId)
    const recipeFabricId = String(outfit?.parentFabricId || '').trim()
    const fabricId = recipeFabricId || fabricChoice[group.key] || ''
    const fabric = fabrics.find(item => String(item.id || '') === fabricId)
    const quantity = group.selections.reduce((sum, selection) => sum + selection.quantity, 0)
    const recipe = recipeFabricId ? Number(outfit?.lengthRequiredPerOutfit) || 0 : 0
    const needsFabric = group.workType !== 'Stitch'
    const problem = !needsFabric || !catalogLoaded ? ''
      : !fabric ? (recipeFabricId ? 'The recipe fabric for this style was not found; fix it in Setup.' : 'Choose the fabric being cut for this style.')
      : ''
    return { group, outfit, fabric, fabricId, recipeFabricId, quantity, recipe, planned: recipe * quantity, problem }
  })
  const canSubmit = tailor.trim() && measurements.every(({ group, problem }) => !problem && (group.workType === 'Stitch' || Number(metres[group.key]) > 0))

  const start = async (event: React.FormEvent) => {
    event.preventDefault()
    if (!canSubmit || saving) return
    setSaving(true)
    setError('')
    try {
      const response = await fetch('/api/readymade/tailor/inventory', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'start-live',
          requestId,
          tailor,
          groups: measurements.map(({ group, fabricId, recipeFabricId }) => ({
            productId: group.productId,
            platform: group.platform,
            orderNumber: group.orderNumber,
            workType: group.workType,
            pieceRate: group.pieceRate,
            productionBatchId: group.productionBatchId,
            ...(group.workType === 'Stitch' ? {} : { actualFabricUsed: Number(metres[group.key]), ...(recipeFabricId ? {} : { fabricId }) }),
            selections: group.selections.map(({ taskId, quantity }) => ({ taskId, quantity })),
          })),
        }),
      })
      const result = await response.json().catch(() => ({}))
      if (!response.ok) throw new Error(result.error || 'Could not start selected work')
      onStarted()
    } catch (failure) {
      setError((failure as Error).message)
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="fixed inset-0 z-[100] overflow-y-auto bg-black/80 p-3 sm:p-6">
      <form onSubmit={start} role="dialog" aria-modal="true" aria-labelledby="start-live-title" className="mx-auto my-4 w-full max-w-2xl space-y-4 rounded-xl border border-gray-700 bg-[#0b0b0b] p-4 shadow-2xl sm:my-10 sm:p-6">
        <div className="flex items-start gap-3">
          <div className="min-w-0 flex-1">
            <h2 id="start-live-title" className="text-xl font-black text-white">Start selected work</h2>
            <p className="mt-1 text-sm text-gray-400">Record fabric usage for production costing only. Starting work and approving QC do not change stock; add finished pieces in Online Readymade inventory.</p>
          </div>
          <button type="button" aria-label="Close" disabled={saving} onClick={onClose} className="flex h-11 w-11 shrink-0 items-center justify-center rounded-lg border border-gray-700 text-gray-300 disabled:opacity-50"><X size={18} /></button>
        </div>
        <label className="block space-y-1 text-xs font-bold uppercase text-gray-400">Tailor
          {isAdmin ? <select value={tailor} onChange={event => setTailor(event.target.value)} className="mt-1 min-h-11 w-full rounded-lg border border-gray-700 bg-black px-3 text-sm font-normal text-white">{tailors.map(name => <option key={name}>{name}</option>)}</select> : <span className="mt-1 flex min-h-11 items-center rounded-lg border border-gray-700 bg-black px-3 text-sm font-normal text-white">{tailor}</span>}
        </label>
        <div className="max-h-[55vh] space-y-3 overflow-y-auto pr-1">
          {measurements.map(({ group, fabric, recipeFabricId, quantity, recipe, planned, problem }) => (
            <section key={group.key} className="space-y-3 rounded-lg border border-gray-800 bg-[#111] p-3 sm:p-4">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="min-w-0">
                  <h3 className="break-words font-bold text-white">{group.product}</h3>
                  <p className="text-xs text-gray-400">{group.platform}{group.orderNumber ? ` · ${group.orderNumber}` : ' · Stock production'} · {group.workType}</p>
                  <p className="mt-1 text-xs text-gray-300">{group.selections.map(selection => `${selection.size} × ${selection.quantity}`).join(' · ')} · {quantity} pcs</p>
                </div>
                <span className="rounded bg-gray-900 px-2 py-1 text-xs text-gray-300">₹{group.pieceRate}/piece labour</span>
              </div>
              {group.workType === 'Stitch' ? (
                <p className="text-xs text-sky-300">Uses the selected approved cutting batch for production costing.</p>
              ) : (
                <div className="grid gap-3 sm:grid-cols-2">
                  <div className="text-xs text-gray-400">{recipeFabricId ? <p>Fabric: <strong className="text-white">{String(fabric?.name || 'Recipe fabric')}</strong></p> : (
                    <label className="block space-y-1 font-bold uppercase">Fabric being cut
                      <select required value={fabricChoice[group.key] || ''} onChange={event => setFabricChoice(current => ({ ...current, [group.key]: event.target.value }))} className="mt-1 min-h-11 w-full rounded-lg border border-gray-700 bg-black px-3 text-sm font-normal normal-case text-white">
                        <option value="">Choose fabric…</option>
                        {fabrics.map(item => <option key={String(item.id)} value={String(item.id)}>{String(item.name)} · {Number(item.currentLength || 0).toFixed(2)} m</option>)}
                      </select>
                    </label>
                  )}<p className="mt-1">Recipe estimate: {recipe ? `${recipe} m/piece · ${planned.toFixed(3)} m for this selection` : 'Not configured'}</p><p className="mt-1">Available now: {Number(fabric?.currentLength || 0).toFixed(3)} m</p></div>
                  <label className="block space-y-1 text-xs font-bold uppercase text-gray-400">Measured fabric used (m)
                    <input required type="number" min="0.001" step="0.001" inputMode="decimal" value={metres[group.key] || ''} onChange={event => setMetres(current => ({ ...current, [group.key]: event.target.value }))} placeholder={planned ? planned.toFixed(3) : 'Enter measured metres'} className="mt-1 min-h-11 w-full rounded-lg border border-gray-700 bg-black px-3 text-base font-normal text-white outline-none focus:border-[#cdfc4c]" />
                  </label>
                  {problem && <p role="alert" className="text-xs font-semibold text-amber-300 sm:col-span-2">{problem}</p>}
                </div>
              )}
            </section>
          ))}
        </div>
        {error && <p role="alert" className="rounded-lg border border-red-800 bg-red-950/40 p-3 text-sm text-red-200">{error}</p>}
        <div className="flex flex-col-reverse gap-2 border-t border-gray-800 pt-3 sm:flex-row sm:justify-end">
          <button type="button" disabled={saving} onClick={onClose} className="min-h-11 rounded-lg border border-gray-700 px-4 text-sm font-bold text-gray-300 disabled:opacity-50">Cancel</button>
          <button type="submit" disabled={saving || !canSubmit} className="min-h-11 rounded-lg bg-[#cdfc4c] px-5 text-sm font-black text-black disabled:opacity-40">{saving ? 'Starting…' : 'Start Live'}</button>
        </div>
      </form>
    </div>
  )
}