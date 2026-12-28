'use client'

import { useEffect, useRef, useState } from 'react'
import { createUuid } from '@/lib/create-uuid'
import { labelPrice, labelPriceText } from '@/lib/label-pricing'
import { prepareFabricLabelUnits, type FabricLabelResult, type FabricLabelUnit } from '@/lib/fabric-labels'

export interface FabricSellingProfile {
  product_id: string
  mode: 'metre' | 'fixed'
  length: number | null
  revision: number
}
export type FabricSellingUnit = FabricLabelUnit
interface Product { id: string; name: string; sellingPrice: number; sourceFabricId?: string; stockQuantity?: number }
interface Props {
  products: Product[]
  units: FabricSellingUnit[]
  storeId: string
  onProfiles: (profiles: FabricSellingProfile[] | null) => void
  onChanged: () => Promise<void>
  onLabels: (units: FabricSellingUnit[]) => void
  onRegisterMissing: (productId: string, profile: FabricSellingProfile) => Promise<FabricSellingUnit[]>
  onBusyChange?: (busy: boolean) => void
}
type Result = FabricLabelResult & { profile?: FabricSellingProfile }
interface PrintJob {
  productId: string
  name: string
  mode: 'metre' | 'fixed'
  profile?: FabricSellingProfile
  units: FabricSellingUnit[]
  registered?: FabricSellingUnit[]
  requests: Map<string, { requestId: string; result?: Result }>
  labels?: FabricSellingUnit[]
}
interface PrintBatch { jobs: PrintJob[]; profiles: FabricSellingProfile[]; skipped: string[]; bulk: boolean }
const button = 'min-h-12 rounded-lg border px-3 text-sm font-bold disabled:opacity-40'

export default function FabricSellingSettings({ products, units, storeId, onProfiles, onChanged, onLabels, onRegisterMissing, onBusyChange }: Props) {
  const [profiles, setProfiles] = useState<FabricSellingProfile[]>([])
  const [choices, setChoices] = useState<Record<string, 'metre' | 'fixed'>>({})
  const [bulkMode, setBulkMode] = useState<'metre' | 'fixed'>('metre')
  const [loaded, setLoaded] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [progress, setProgress] = useState<{ completed: number; total: number } | null>(null)
  const [retry, setRetry] = useState(0)
  const pending = useRef<PrintBatch | null>(null)
  const working = useRef(false)
  useEffect(() => {
    let active = true
    setLoaded(false); setError(''); onProfiles(null)
    if (!['online', 'fc', 'br'].includes(storeId)) return
    void (async () => {
      try {
        const response = await fetch(`/api/inventory/fabric-selling?storeId=${storeId}`, { credentials: 'include', cache: 'no-store' })
        const result = await response.json()
        if (!response.ok) throw new Error(result.error || 'Could not load fabric labels')
        if (active) {
          setProfiles(result.profiles); onProfiles(result.profiles)
          setChoices({}); setLoaded(true)
        }
      } catch (failure) { if (active) setError(failure instanceof Error ? failure.message : 'Could not load fabric labels') }
    })()
    return () => { active = false }
  }, [storeId, retry])

  const available = (product: Product) => units.filter(unit =>
    (unit.product_id === product.id || !!product.sourceFabricId && unit.product_id === product.sourceFabricId)
    && unit.location_type === storeId && !unit.location_id && !unit.archived_at
    && ['fabric_roll', 'fabric_cut'].includes(unit.unit_type)
    && ['available', 'back_room', 'on_rack'].includes(unit.status) && Number(unit.current_quantity) > 0)

  async function reload() {
    if (working.current) return
    working.current = true
    setBusy(true); onBusyChange?.(true)
    try {
      await onChanged()
      pending.current = null
      setRetry(value => value + 1)
    } catch (failure) { setError(failure instanceof Error ? failure.message : 'Could not refresh fabric labels') }
    finally { working.current = false; setBusy(false); onBusyChange?.(false) }
  }

  async function print(selected: Product[], mode: 'metre' | 'fixed') {
    if (working.current) return
    working.current = true
    setBusy(true); onBusyChange?.(true); setError(''); setNotice('')
    try {
      if (!pending.current) {
        const identifiers = new Set<string>()
        for (const product of selected) {
          for (const id of Array.from(new Set([product.id, product.sourceFabricId].filter((value): value is string => !!value)))) {
            if (identifiers.has(id)) throw new Error('Some selected fabrics share a stock identity. Print them separately to avoid duplicating labels.')
            identifiers.add(id)
          }
        }
        const skipped = selected.filter(product => product.stockQuantity !== undefined && product.stockQuantity <= 0 && !available(product).length)
        const eligible = selected.filter(product => !skipped.includes(product))
        if (!eligible.length) throw new Error('No available fabric stock at this location to print.')
        const unpriced = eligible.filter(product => !labelPrice(product.sellingPrice, mode === 'fixed' ? 'fabric_cut' : 'fabric_roll', storeId, { current_quantity: mode === 'fixed' ? 2.5 : 1 }))
        if (unpriced.length) throw new Error(`Set a selling price before printing: ${unpriced.map(product => product.name).join(', ')}.`)
        pending.current = { profiles: [...profiles], skipped: skipped.map(product => product.name), bulk: selected.length > 1,
          jobs: eligible.map(product => ({ productId: product.id, name: product.name, mode, profile: profiles.find(profile => profile.product_id === product.id),
            units: available(product), requests: new Map() })) }
      }
      const batch = pending.current
      const failures: string[] = []
      let nextJob = 0
      const updateProgress = () => setProgress({ completed: batch.jobs.filter(job => !!job.labels).length, total: batch.jobs.length })
      updateProgress()
      const prepare = async (job: PrintJob) => {
        const request = async (change: Record<string, unknown>): Promise<Result> => {
          const payload = { ...change, productId: job.productId, storeId }
          const signature = JSON.stringify(payload)
          let step = job.requests.get(signature)
          if (!step) { step = { requestId: createUuid() }; job.requests.set(signature, step) }
          if (step.result) return step.result
          const response = await fetch('/api/inventory/fabric-selling', { method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ ...payload, requestId: step.requestId }) })
          const result: Result & { error?: string } = await response.json()
          if (!response.ok) throw new Error(result.error || 'Could not prepare fabric labels')
          step.result = result
          return result
        }
        const length = job.mode === 'fixed' ? 2.5 : null
        let profile = job.profile
        if (!profile || profile.mode !== job.mode || profile.length !== length) {
          const result = await request({ action: 'default', mode: job.mode, length, expectedRevision: profile?.revision || 0 })
          if (!result.profile) throw new Error('The fabric label choice was not saved. Retry preparing labels.')
          profile = result.profile
        }
        batch.profiles = [...batch.profiles.filter(entry => entry.product_id !== job.productId), profile]
        setProfiles(batch.profiles); onProfiles(batch.profiles)
        job.registered ??= await onRegisterMissing(job.productId, profile)
        const current = Array.from(new Map([...job.units, ...job.registered].map(unit => [unit.barcode, unit])).values())
        job.labels = await prepareFabricLabelUnits(current, job.mode, request)
        if (!job.labels.length) batch.skipped.push(job.name)
        updateProgress()
      }
      const worker = async () => {
        while (!failures.length && nextJob < batch.jobs.length) {
          const job = batch.jobs[nextJob++]
          if (job.labels) continue
          try { await prepare(job) }
          catch (failure) { failures.push(`${job.name}: ${failure instanceof Error ? failure.message : 'Could not prepare fabric labels'}`) }
        }
      }
      await Promise.all(Array.from({ length: Math.min(4, batch.jobs.length) }, worker))
      if (failures.length) throw new Error(failures.join('; '))
      const labels = batch.jobs.flatMap(job => job.labels || [])
      if (!labels.length) throw new Error('No available fabric stock at this location to print.')
      await onChanged()
      pending.current = null
      if (batch.skipped.length) setNotice(`No stock to label: ${batch.skipped.join(', ')}.`)
      onLabels(labels)
    } catch (failure) {
      setError(`${failure instanceof Error ? failure.message : 'Could not prepare fabric labels'}${pending.current ? ' Retry to finish, or reload for current stock. Completed label updates will not be duplicated.' : ''}`)
    } finally { setProgress(null); working.current = false; setBusy(false); onBusyChange?.(false) }
  }
  return <section aria-label="Fabric selling lengths" className="space-y-3 rounded-xl border border-emerald-800 p-3">
    <h4 className="text-sm font-bold text-white">Print fabric labels</h4>
    {!loaded && !error && <p className="text-xs text-emerald-200">Loading labels...</p>}
    {error && <div role="alert" className="space-y-2 text-xs text-red-300"><p>{error}</p><button type="button" className={`${button} border-emerald-700 text-lime-200`} disabled={busy} onClick={() => void reload()}>Reload labels</button></div>}
    {notice && <p role="status" className="text-xs text-amber-200">{notice}</p>}
    {busy && progress && <p role="status" className="text-xs text-emerald-200">Preparing labels: {progress.completed} of {progress.total} fabrics ready.</p>}
    {loaded && products.length > 1 && <div className="space-y-3 border-t border-emerald-800 pt-3">
      <p className="text-sm font-bold text-white">Print all {products.length} selected fabrics together</p>
      <div role="group" aria-label="Format for all fabric labels" className="grid grid-cols-2 gap-2">
        {(['metre', 'fixed'] as const).map(value => <button key={value} type="button" aria-pressed={bulkMode === value} disabled={busy || !!pending.current}
          className={`${button} ${bulkMode === value ? 'border-lime-400 bg-lime-400 text-emerald-950' : 'border-emerald-700 text-emerald-200'}`}
          onClick={() => setBulkMode(value)}>{value === 'metre' ? 'All by metre' : 'All 2.5 m pieces'}</button>)}
      </div>
      <p className="text-xs text-emerald-200">This sets the label format for all selected fabrics. 2.5 m pieces split rolls into separately tracked pieces; shorter remainders keep their own labels. Total stock stays the same. Attach each new label to its matching cut and replace obsolete labels.</p>
      <button type="button" className={`${button} w-full border-lime-400 bg-lime-400 text-emerald-950`}
        disabled={busy || !!pending.current && !pending.current.bulk}
        onClick={() => void print(products, bulkMode)}>{busy && pending.current?.bulk ? 'Preparing labels...' : pending.current?.bulk ? 'Retry printing all labels' : 'Print all fabric labels'}</button>
    </div>}
    {loaded && products.map(product => {
      const profile = profiles.find(profile => profile.product_id === product.id)
      const singleJob = pending.current && !pending.current.bulk ? pending.current.jobs[0] : null
      const mode = singleJob?.productId === product.id ? singleJob.mode : choices[product.id] || (profile?.mode === 'fixed' && Number(profile.length) === 2.5 ? 'fixed' : 'metre')
      const preview = labelPrice(product.sellingPrice, mode === 'fixed' ? 'fabric_cut' : 'fabric_roll', storeId, { current_quantity: mode === 'fixed' ? 2.5 : 1 })
      return <div key={product.id} className="space-y-3 border-t border-emerald-800 pt-3">
        <p className="break-words text-sm font-bold text-white">{product.name}</p>
        <div role="group" aria-label={`Label format ${product.name}`} className="grid grid-cols-2 gap-2">
          {(['metre', 'fixed'] as const).map(value => <button key={value} type="button" aria-pressed={mode === value} disabled={busy || !!pending.current}
            className={`${button} ${mode === value ? 'border-lime-400 bg-lime-400 text-emerald-950' : 'border-emerald-700 text-emerald-200'}`}
            onClick={() => setChoices(previous => ({ ...previous, [product.id]: value }))}>{value === 'metre' ? 'By metre' : '2.5 m pieces'}</button>)}
        </div>
        <p className="text-sm font-bold text-lime-200">{preview ? labelPriceText(preview) : 'Set a selling price before printing.'}</p>
        <p className="text-xs text-emerald-200">{mode === 'fixed' ? 'Attach one label to each 2.5 m cut. Any shorter remainder keeps a separate label.' : 'One label per existing roll or piece, priced per metre.'} Total stock stays the same.</p>
        <button type="button" className={`${button} w-full border-lime-400 bg-lime-400 text-emerald-950`}
          disabled={busy || !preview || !!pending.current && singleJob?.productId !== product.id}
          onClick={() => void print([product], mode)}>{busy && singleJob?.productId === product.id ? 'Preparing labels...' : singleJob?.productId === product.id ? 'Retry printing labels' : 'Print labels'}</button>
      </div>
    })}
  </section>
}
