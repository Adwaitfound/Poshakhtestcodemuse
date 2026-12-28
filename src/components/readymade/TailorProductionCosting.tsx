'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import { createUuid } from '@/lib/create-uuid'
import { csvCell } from '@/lib/offline-stock-export'
import { positiveSizeCounts, productionEstimate, remainingProductionSizes } from '@/lib/tailor-production-ui'
import type { TailorProductionBatch as Batch, TailorProductionReceipt as Receipt, TailorProductionWorkspace as Workspace, TailorProductionCommand } from '@/lib/tailor-production'
import { useTailorProductImages, resolveTailorProductImage } from '@/lib/tailor-product-images'
import TailorProductImage from './TailorProductImage'
import StylePicker from './StylePicker'
import ProductionCostBreakdown from './ProductionCostBreakdown'

const endpoint = '/api/readymade/tailor/production'
const sizes = ['XXS', 'XS', 'S', 'M', 'L', 'XL', 'XXL', 'XXXL', 'FREE', 'Custom size']
const day = () => new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' })
const money = (value: number) => `₹${Number(value).toLocaleString('en-IN', { maximumFractionDigits: 2 })}`
const inputClass = 'w-full rounded-lg border border-gray-700 bg-black px-3 py-2 text-sm text-white'

type View = 'batches' | 'plan' | 'reports'
export default function TailorProductionCosting({ tailors, onChanged, canManage = true, canReceive = canManage, canSeeCosts = true, onPendingSaveChange, initialView = 'batches' }: {
  tailors: string[]
  onChanged: () => void
  canManage?: boolean
  canReceive?: boolean
  canSeeCosts?: boolean
  onPendingSaveChange?: (pending: boolean) => void
  initialView?: View
}) {
  const [workspace, setWorkspace] = useState<Workspace | null>(null)
  const imageMetadata = useTailorProductImages()
  const [view, setView] = useState<View>(initialView)
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [pending, setPending] = useState(false)
  const [metresOverridden, setMetresOverridden] = useState(false)
  const [secondFabric, setSecondFabric] = useState<{ fabricId: string; plannedMetres: string } | null>(null)
  const [actualSecondMetres, setActualSecondMetres] = useState('')
  const [proof, setProof] = useState<Receipt | null>(null)
  const [proofLoading, setProofLoading] = useState(false)
  const locked = useRef(false)
  const retryRequest = useRef<{ payload: TailorProductionCommand; saved: () => void } | null>(null)
  const mounted = useRef(true)
  const [form, setForm] = useState({
    productId: '', fabricId: '', plannedMetres: '', workType: 'Both',
    cuttingRate: '0', stitchingRate: '', accessoriesCost: '0', packagingCost: '0', otherCost: '0',
    tailor: tailors[0] || '',
    date: day(), sizes: {} as Record<string, string>,
  })
  const [receiving, setReceiving] = useState<Batch | null>(null)
  const [receipt, setReceipt] = useState({ date: day(), actualFabricMetres: '', notes: '', confirmed: false, accepted: {} as Record<string, string>, rejected: {} as Record<string, string>, rework: {} as Record<string, string> })
  const [status, setStatus] = useState('')
  const section = useRef<HTMLElement | null>(null)

  const refresh = useCallback(async () => {
    if (locked.current || retryRequest.current) return
    setLoading(true)
    try {
      const response = await fetch(endpoint, { credentials: 'include', cache: 'no-store' })
      const body = await response.json()
      if (!response.ok) throw new Error(body.error || 'Could not load production batches.')
      if (mounted.current) { setWorkspace(body); setError('') }
    } catch (failure) {
      if (mounted.current) setError(failure instanceof Error ? failure.message : 'Could not load production batches.')
    } finally { if (mounted.current) setLoading(false) }
  }, [])
  useEffect(() => {
    mounted.current = true
    void refresh()
    return () => { mounted.current = false }
  }, [refresh])
  useEffect(() => {
    if (!receiving || !workspace || pending) return
    const latest = workspace.batches.find(batch => batch.id === receiving.id)
    if (!latest || latest.status !== 'in_production') { setReceiving(null); return }
    if (latest.revision !== receiving.revision) {
      setReceiving(latest)
      setReceipt(current => ({ ...current, confirmed: false }))
    }
  }, [workspace, receiving, pending])
  useEffect(() => {
    onPendingSaveChange?.(pending)
    const warn = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = '' }
    if (pending) window.addEventListener('beforeunload', warn)
    return () => { window.removeEventListener('beforeunload', warn) }
  }, [pending, onPendingSaveChange])

  const send = async (request: { payload: TailorProductionCommand; saved: () => void }) => {
    if (locked.current) return
    locked.current = true
    setSaving(true)
    setError('')
    try {
      const response = await fetch(endpoint, { method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(request.payload) })
      const body = await response.json()
      if (!response.ok) {
        if (response.status < 500) { retryRequest.current = null; if (mounted.current) setPending(false) }
        throw new Error(body.error || 'Production save was not confirmed.')
      }
      retryRequest.current = null
      if (mounted.current) {
        setPending(false)
        request.saved()
        setStatus('Saved and confirmed by the server.')
      }
      if (mounted.current) onChanged()
    } catch (failure) {
      if (mounted.current) setError(failure instanceof Error ? failure.message : 'Save was not confirmed. Retry the same request.')
    } finally {
      locked.current = false
      if (mounted.current) setSaving(false)
    }
    if (!retryRequest.current) await refresh()
  }
  const commit = async (payload: Omit<Extract<TailorProductionCommand, { action: 'create' }>, 'requestId'> | Omit<Extract<TailorProductionCommand, { action: 'receive' }>, 'requestId'> | Omit<Extract<TailorProductionCommand, { action: 'start' | 'return-to-queue' | 'cancel' }>, 'requestId'>, saved: () => void = () => {}) => {
    if (locked.current || retryRequest.current) return
    const request = { payload: { ...payload, requestId: createUuid() }, saved }
    retryRequest.current = request
    setPending(true)
    await send(request)
  }
  const product = workspace?.products.find(item => item.id === form.productId)
  const plannedSizeTotal = Object.values(form.sizes).reduce((sum, raw) => sum + Number(raw || 0), 0)
  const recipeMetres = Number(product?.lengthRequiredPerOutfit || 0) * plannedSizeTotal
  useEffect(() => {
    if (metresOverridden) return
    const plannedMetres = Number.isFinite(recipeMetres) && recipeMetres > 0 ? String(recipeMetres) : ''
    setForm(current => current.plannedMetres === plannedMetres ? current : { ...current, plannedMetres })
  }, [recipeMetres, metresOverridden])
  const fabricId = form.fabricId || product?.parentFabricId || ''
  const fabric = workspace?.fabrics.find(item => item.id === fabricId)
  const secondary = workspace?.fabrics.find(item => item.id === secondFabric?.fabricId)
  const useSecondFabric = !!workspace?.supportsSecondFabric && secondFabric !== null
  let estimate: ReturnType<typeof productionEstimate> | null = null
  let estimateError = ''
  try {
    const counts = positiveSizeCounts(form.sizes)
    if ((fabric && !(Number(fabric.costPerMetre) > 0)) || (useSecondFabric && secondary && !(Number(secondary.costPerMetre) > 0))) estimateError = 'Fabric cost per metre is missing or invalid. Set the inventory rate for each selected fabric before planning.'
    else if (useSecondFabric && (!secondary || secondary.id === fabricId || !(Number(secondFabric.plannedMetres) > 0))) estimateError = 'Choose a different second fabric and enter positive planned metres.'
    else if (form.cuttingRate === '' || form.stitchingRate === '') estimateError = 'Review the missing cutting/stitching rate before saving.'
    else if (Object.keys(counts).length && fabric) estimate = productionEstimate({
      pieces: Object.values(counts).reduce((sum, count) => sum + count, 0),
      metres: Number(form.plannedMetres), fabricRate: Number(fabric.costPerMetre),
      ...(useSecondFabric && secondary ? { secondMetres: Number(secondFabric.plannedMetres), secondFabricRate: Number(secondary.costPerMetre) } : {}),
      cuttingRate: Number(form.cuttingRate), stitchingRate: form.workType === 'Cut' ? 0 : Number(form.stitchingRate),
      extras: Number(form.accessoriesCost) + Number(form.packagingCost) + Number(form.otherCost),
    })
  } catch (failure) { estimateError = failure instanceof Error ? failure.message : 'Correct the planned values.' }

  const create = async (event: React.FormEvent) => {
    event.preventDefault()
    try {
      if (!estimate || !fabric || !form.productId || !form.plannedMetres || Number(form.plannedMetres) <= 0) throw new Error('Choose an outfit, fabric, positive planned metres and whole sizes.')
      const plannedSizes = positiveSizeCounts(form.sizes)
      await commit({
        action: 'create', expectedRevision: 0, productId: form.productId, sizes: plannedSizes, fabricId,
        ...(useSecondFabric && secondary ? { secondFabric: { fabricId: secondary.id, plannedMetres: Number(secondFabric.plannedMetres) } } : {}),
        plannedMetres: Number(form.plannedMetres), workType: form.workType === 'Cut' ? 'Cut' : 'Both',
        cuttingRate: Number(form.cuttingRate), stitchingRate: Number(form.stitchingRate),
        accessoriesCost: Number(form.accessoriesCost), packagingCost: Number(form.packagingCost), otherCost: Number(form.otherCost),
        tailor: form.tailor, date: form.date,
      }, () => { setView('batches'); setMetresOverridden(false); setSecondFabric(null); setForm(current => ({ ...current, sizes: {}, plannedMetres: '' })) })
    } catch (failure) { setError(failure instanceof Error ? failure.message : 'Correct the batch details.') }
  }
  const receive = async (event: React.FormEvent) => {
    event.preventDefault()
    if (!receiving) return
    try {
      if (!receipt.confirmed) throw new Error('Confirm the actual stock movements before posting.')
      const accepted = positiveSizeCounts(receipt.accepted)
      const rejected = positiveSizeCounts(receipt.rejected)
      const rework = positiveSizeCounts(receipt.rework)
      const remaining = remainingProductionSizes(receiving.sizes, receiving.acceptedSizes, receiving.rejectedSizes)
      for (const size of Object.keys(receiving.sizes)) {
        if ((accepted[size] || 0) + (rejected[size] || 0) + (rework[size] || 0) > remaining[size]) throw new Error(`${size}: receipt exceeds the ${remaining[size]} remaining pieces.`)
      }
      if (!Object.keys(accepted).length && !Object.keys(rejected).length && !Object.keys(rework).length) throw new Error('Enter at least one received or rework piece.')
      await commit({
        action: 'receive', expectedRevision: receiving.revision, batchId: receiving.id, date: receipt.date,
        ...(receiving.fabricPlan?.[1] ? { actualSecondFabricMetres: Number(actualSecondMetres) } : {}),
        actualFabricMetres: Number(receipt.actualFabricMetres), accepted, rejected, rework,
        imageUrls: {}, notes: receipt.notes, confirmed: true,
      }, () => { setReceiving(null); setReceipt(current => ({ ...current, confirmed: false })) })
    } catch (failure) { setError(failure instanceof Error ? failure.message : 'Correct the receipt details.') }
  }

  const showProof = async (receiptId: string) => {
    setProof(null)
    setProofLoading(true)
    setError('')
    try {
      const response = await fetch(`${endpoint}?receiptId=${encodeURIComponent(receiptId)}`, { credentials: 'include', cache: 'no-store' })
      const body = await response.json()
      if (!response.ok) throw new Error(body.error || 'Could not load receipt QC proof.')
      if (mounted.current) setProof(body.receipt)
    } catch (failure) {
      if (mounted.current) setError(failure instanceof Error ? failure.message : 'Could not load receipt QC proof.')
    } finally { if (mounted.current) setProofLoading(false) }
  }

  const exportReceipts = () => {
    if (!workspace) return
    const rows: Array<Array<string | number>> = [['Batch', 'Outfit', 'Date', 'Work type', 'Actual metres', 'Accepted', 'Rejected', 'Rework', 'Total cost', 'Cost per accepted piece']]
    for (const item of workspace.receipts) {
      const batch = workspace.batches.find(value => value.id === item.batchId)
      rows.push([item.batchId, batch?.productName || '', item.date, batch?.workType || '', item.actualFabricMetres, Object.values(item.accepted).reduce((sum, count) => sum + count, 0), Object.values(item.rejected).reduce((sum, count) => sum + count, 0), Object.values(item.rework).reduce((sum, count) => sum + count, 0), item.actualTotalCost, item.actualCostPerAcceptedPiece ?? ''])
    }
    const url = URL.createObjectURL(new Blob([rows.map(row => row.map(csvCell).join(',')).join('\r\n')], { type: 'text/csv;charset=utf-8' }))
    const link = document.createElement('a')
    link.href = url
    link.download = `tailor-production-receipts-${day()}.csv`
    link.click()
    URL.revokeObjectURL(url)
  }

  return <section ref={section} aria-label="Production costing" className="space-y-5">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <div><h2 className="text-xl font-black">{canSeeCosts ? 'Production & costing' : 'Production'}</h2><p className="text-sm text-gray-400">Independent material records. Mark Received to deduct actual fabric from Online fabric inventory. Tasks and finished stock are unchanged.</p></div>
      <button type="button" disabled={saving || pending} onClick={() => void refresh()} className="rounded-lg border border-gray-700 px-4 py-2 text-sm">Refresh batches</button>
    </div>
    {error && <div role="alert" className="rounded-xl border border-rose-800 bg-rose-950/40 p-4 text-sm text-rose-200">{error}</div>}
    {status && <p role="status" className="text-sm text-lime-300">{status}</p>}
    {pending && <div role="status" className="rounded-xl border border-amber-700 p-4 text-sm text-amber-200">A save is unconfirmed. Keep this view open and retry before making another change.<button disabled={saving} type="button" onClick={() => { if (retryRequest.current) void send(retryRequest.current) }} className="ml-3 rounded border border-amber-500 px-3 py-2">Retry exact save</button></div>}
    {workspace?.warnings?.map(warning => <p role="status" key={warning} className="text-sm text-amber-300">{warning}</p>)}
    {!workspace && loading && <p role="status">Loading production batches…</p>}
    {workspace && <>
      <div className="flex gap-2 overflow-x-auto">
        {(['batches', ...(canManage && canSeeCosts ? ['plan'] : []), ...(canSeeCosts ? ['reports'] : [])] as View[]).map(item => <button key={item} type="button" disabled={pending || saving} onClick={() => setView(item)} className={`rounded-lg border px-4 py-2 text-sm ${view === item ? 'border-[#cdfc4c] text-[#cdfc4c]' : 'border-gray-700'}`}>{item === 'plan' ? 'Plan new batch' : item === 'reports' ? 'Cost reports' : 'Batch progress'}</button>)}
      </div>
      <fieldset disabled={saving || pending} className="min-w-0 space-y-5">
      {view === 'plan' && canManage && canSeeCosts && <form onSubmit={create} className="space-y-4 rounded-xl border border-gray-800 bg-[#111] p-4">
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="min-w-0 space-y-2 text-xs text-gray-400"><p>Outfit / standardized SKU</p><StylePicker valueMode="id" label="Select production outfit" products={workspace.products.filter(item => typeof item.name === 'string' && item.name.trim()).map(item => ({ id: item.id, name: `${item.name}${item.sku ? ` · ${item.sku}` : ''}`, image: resolveTailorProductImage(imageMetadata, { productId: item.id, sku: item.sku, imageUrl: item.imageUrl }) }))} value={form.productId} onChange={productId => { const selected = workspace.products.find(item => item.id === productId); setMetresOverridden(false); setForm(current => ({ ...current, productId, fabricId: '', plannedMetres: '', cuttingRate: current.workType === 'Cut' ? String(selected?.cuttingCost ?? '') : '0', stitchingRate: String(selected?.stitchingCost ?? '') })) }} />{product && <div className="flex items-center gap-3"><TailorProductImage name={product.name || 'Selected outfit'} image={resolveTailorProductImage(imageMetadata, { productId: product.id, sku: product.sku, imageUrl: product.imageUrl })} fallback={product.imageUrl} className="h-28 w-24" /><span>Selected outfit · click image to enlarge</span></div>}</div>
          <div className="min-w-0 space-y-2 text-xs text-gray-400"><p>Fabric / reviewed override</p><StylePicker valueMode="id" label="Select production fabric" products={workspace.fabrics.filter(item => typeof item.name === 'string' && item.name.trim()).map(item => ({ id: item.id, name: `${item.name} · ${item.costPerMetre === null ? 'Rate missing' : `${money(item.costPerMetre)}/m`} · ${item.metres}m available`, image: resolveTailorProductImage(imageMetadata, { productId: item.id }) }))} value={fabricId} onChange={fabricId => setForm(current => ({ ...current, fabricId }))} />{fabric && <div className="flex items-center gap-3"><TailorProductImage name={fabric.name} image={resolveTailorProductImage(imageMetadata, { productId: fabric.id })} className="h-28 w-24" /><span>Selected fabric · click image to enlarge</span></div>}</div>
          <label className="text-xs text-gray-400">Work type<select className={inputClass} value={form.workType} onChange={event => setForm(current => ({ ...current, workType: event.target.value }))}><option value="Both">Cutting & stitching</option><option value="Cut">Cutting only</option></select></label>
          <label className="text-xs text-gray-400">Tailor<select required className={inputClass} value={form.tailor} onChange={event => setForm(current => ({ ...current, tailor: event.target.value }))}><option value="">Choose tailor</option>{tailors.map(name => <option key={name}>{name}</option>)}</select></label>
          <label className="text-xs text-gray-400">{useSecondFabric ? 'First fabric planned metres' : 'Planned metres'}<input required type="number" min="0.001" step="0.001" className={inputClass} value={form.plannedMetres} onChange={event => { setMetresOverridden(true); setForm(current => ({ ...current, plannedMetres: event.target.value })) }} />{recipeMetres > 0 && <span>Recipe estimate {recipeMetres.toFixed(3)}m <button type="button" onClick={() => { setMetresOverridden(false); setForm(current => ({ ...current, plannedMetres: String(recipeMetres) })) }} className="text-lime-300 underline">Use recipe estimate</button></span>}</label>
          <label className="text-xs text-gray-400">Production date<input required type="date" className={inputClass} value={form.date} onChange={event => setForm(current => ({ ...current, date: event.target.value }))} /></label>
        </div>
        {workspace.supportsSecondFabric && (secondFabric ? <div className="grid gap-3 rounded-lg border border-gray-800 p-3 sm:grid-cols-2">
          <div className="min-w-0 space-y-2 text-xs text-gray-400"><p>Second fabric</p><StylePicker valueMode="id" label="Select second production fabric" products={workspace.fabrics.filter(item => item.id !== fabricId && typeof item.name === 'string' && item.name.trim()).map(item => ({ id: item.id, name: `${item.name} · ${item.costPerMetre === null ? 'Rate missing' : `${money(item.costPerMetre)}/m`} · ${item.metres}m available`, image: resolveTailorProductImage(imageMetadata, { productId: item.id }) }))} value={secondFabric.fabricId} onChange={id => setSecondFabric(current => current && ({ ...current, fabricId: id }))} /></div>
          <label className="text-xs text-gray-400">Second fabric planned metres<input required type="number" min="0.001" step="0.001" className={inputClass} value={secondFabric.plannedMetres} onChange={event => { const plannedMetres = event.target.value; setSecondFabric(current => current && ({ ...current, plannedMetres })) }} /></label>
          <button type="button" className="w-fit text-sm text-gray-300 underline" onClick={() => setSecondFabric(null)}>Remove second fabric</button>
        </div> : <button type="button" className="rounded border border-gray-700 px-3 py-2 text-sm" onClick={() => setSecondFabric({ fabricId: '', plannedMetres: '' })}>Add second fabric</button>)}
        <div className="grid grid-cols-3 gap-2 sm:grid-cols-5">{sizes.map(size => <label key={size} className="text-xs text-gray-400">{size}{product?.variants?.find(variant => variant.size === size)?.sku && <span className="block truncate" title={product.variants.find(variant => variant.size === size)?.sku}>{product.variants.find(variant => variant.size === size)?.sku}</span>}<input aria-label={`Planned ${size}`} type="number" min="0" step="1" className={inputClass} value={form.sizes[size] || ''} onChange={event => setForm(current => ({ ...current, sizes: { ...current.sizes, [size]: event.target.value } }))} /></label>)}</div>
        <div className="grid gap-3 sm:grid-cols-3">{([['cuttingRate', 'Cutting / piece'], ['stitchingRate', 'Stitching / piece'], ['accessoriesCost', 'Accessories / batch'], ['packagingCost', 'Packaging / batch'], ['otherCost', 'Other / batch']] as const).map(([key, label]) => <label key={key} className="text-xs text-gray-400">{label}<input required type="number" min="0" step="0.01" className={inputClass} value={form[key]} onChange={event => setForm(current => ({ ...current, [key]: event.target.value }))} /></label>)}</div>
        {estimateError && <p role="alert" className="text-sm text-rose-300">{estimateError}</p>}
        {estimate && <div className="rounded-lg border border-lime-900 p-3 text-sm"><p>Fabric {money(estimate.fabric)} + estimated labour {money(estimate.labour)} + batch extras {money(Number(form.accessoriesCost) + Number(form.packagingCost) + Number(form.otherCost))}</p><p className="text-lg font-bold text-[#cdfc4c]">{money(estimate.total)} total · {money(estimate.perPiece)} / outfit</p><p className="text-xs text-gray-400">Labour is a costing estimate, not ledger earnings. No tasks or follow-on batches are created. Server freezes current rates when saved.</p></div>}
        <button type="submit" className="rounded-lg bg-[#cdfc4c] px-5 py-3 font-bold text-black">Create production batch — no stock deduction</button>
      </form>}
      {view === 'batches' && <div className="space-y-3">{!workspace.batches.length && <p className="text-gray-400">No costed batches yet. Existing historical tasks are unchanged.</p>}{workspace.batches.map(batch => {
        const remaining = remainingProductionSizes(batch.sizes, batch.acceptedSizes, batch.rejectedSizes)
        return <article key={batch.id} className="rounded-xl border border-gray-800 bg-[#111] p-4">
          <div className="flex gap-3"><TailorProductImage name={batch.productName} image={resolveTailorProductImage(imageMetadata, { productId: batch.productId, sku: batch.sku })} fallback={workspace.products.find(item => item.id === batch.productId)?.imageUrl} /><div className="min-w-0 flex-1"><h3 className="break-words font-bold">{batch.productName}</h3><p className="text-xs text-gray-400">{batch.workType} · {batch.tailor} · {batch.status} · {batch.id.slice(0, 8)}</p><p className="text-sm">{Object.entries(batch.sizes).map(([size, count]) => `${size} × ${count}`).join(' · ')}</p><p className="text-xs text-gray-400">Remaining: {Object.entries(remaining).filter(([, count]) => count).map(([size, count]) => `${size} × ${count}`).join(' · ') || 'None'}</p>{canSeeCosts && <p className="text-lime-300">Estimate {money(batch.estimatedTotalCost)} · {money(batch.estimatedCostPerPiece)}/piece</p>}{canSeeCosts && batch.parentBatchId && <p className="text-xs text-sky-300">Cutting costs carried from {batch.parentBatchId.slice(0, 8)}; fabric is not deducted again.</p>}</div></div>
          {canSeeCosts && <ProductionCostBreakdown batch={batch} receipts={workspace.receipts} />}
          <div className="mt-3 flex flex-wrap gap-2">
            {batch.taskId && <p className="text-sm text-amber-300">Historical linked batch - preserved read-only.</p>}
            {canManage && !batch.taskId && batch.status === 'queued' && <button type="button" onClick={() => void commit({ action: 'start', batchId: batch.id, expectedRevision: batch.revision })} className="rounded border border-lime-700 px-3 py-2 text-sm">Start production</button>}
            {canReceive && !batch.taskId && batch.status === 'in_production' && <button type="button" onClick={() => { setReceiving(batch); setActualSecondMetres(''); setReceipt({ date: day(), actualFabricMetres: '', notes: '', confirmed: false, accepted: {}, rejected: {}, rework: {} }) }} className="rounded bg-[#cdfc4c] px-3 py-2 text-sm font-bold text-black">Mark Received</button>}
            {canManage && !batch.taskId && batch.status === 'queued' && <button type="button" onClick={() => { if (window.confirm('Cancel this queued batch? No stock will change.')) void commit({ action: 'cancel', batchId: batch.id, expectedRevision: batch.revision }) }} className="rounded border border-rose-900 px-3 py-2 text-sm">Cancel batch</button>}
            {canManage && !batch.taskId && batch.status === 'in_production' && !workspace.receipts.some(item => item.batchId === batch.id) && <button type="button" onClick={() => { if (window.confirm('Return this unreceived batch to the queue? Stock is unchanged.')) void commit({ action: 'return-to-queue', batchId: batch.id, expectedRevision: batch.revision }) }} className="rounded border border-gray-700 px-3 py-2 text-sm">Return to queue</button>}
          </div>
        </article>
      })}</div>}
      {view === 'reports' && canSeeCosts && <div className="space-y-4"><button type="button" onClick={exportReceipts} className="rounded border border-gray-700 px-3 py-2 text-sm">Export receipt costs CSV</button>
        <div className="overflow-x-auto"><table className="w-full text-left text-sm"><thead><tr><th className="p-2">Outfit / batch</th><th className="p-2">Planned metres</th><th className="p-2">Actual metres</th><th className="p-2">Metre variance</th><th className="p-2">Estimate</th><th className="p-2">Receipt cost incl. estimated labour</th></tr></thead><tbody>{workspace.batches.map(batch => {
          const records = workspace.receipts.filter(item => item.batchId === batch.id)
          const metres = records.reduce((sum, item) => sum + Number(item.actualFabricMetres), 0)
          const cost = records.reduce((sum, item) => sum + item.actualTotalCost, 0)
          return <tr key={batch.id} className="border-t border-gray-800"><td className="p-2">{batch.productName}<span className="block text-xs text-gray-500">{batch.workType} · {batch.id.slice(0, 8)}</span></td><td className="p-2">{batch.plannedMetres}m</td><td className="p-2">{records.length ? `${metres.toFixed(3)}m` : 'Not received'}</td><td className="p-2">{records.length ? `${(metres - batch.plannedMetres).toFixed(3)}m${batch.status !== 'completed' ? ' (partial)' : ''}` : '—'}</td><td className="p-2">{money(batch.estimatedTotalCost)}</td><td className="p-2">{records.length ? money(cost) : 'Not received'}</td></tr>
        })}</tbody></table></div>
        {workspace.batches.map(batch => <div key={batch.id}><h3 className="text-sm font-bold">{batch.productName} · {batch.id.slice(0, 8)}</h3><ProductionCostBreakdown batch={batch} receipts={workspace.receipts} /></div>)}
        <p className="text-sm text-gray-400">New receipts record actual fabric plus estimated labour and allocated extras, not task wages. Historical Stitch costs include carried Cut costs: do not sum parent and child totals. Historical Production Line reports are not rewritten.</p>
        {workspace.receipts.length ? workspace.receipts.map(item => <article key={item.id} className="rounded-xl border border-gray-800 p-4 text-sm">
          <p className="font-bold">{workspace.batches.find(batch => batch.id === item.batchId)?.productName || item.batchId} · {item.date}</p>
          <p>Actual fabric {item.actualFabricMetres}m · Accepted {Object.values(item.accepted).reduce((sum, count) => sum + count, 0)} · Rejected {Object.values(item.rejected).reduce((sum, count) => sum + count, 0)} · Rework {Object.values(item.rework).reduce((sum, count) => sum + count, 0)}</p>
          {item.fabricUsage?.map(line => <p key={line.fabricId} className="text-xs text-gray-400">{line.fabricName}: {line.actualMetres}m · {money(line.fabricCost)}</p>)}
          {(['accepted', 'rejected', 'rework'] as const).map(kind => <p key={kind} className="text-xs text-gray-400">{kind}: {Object.entries(item[kind]).map(([size, count]) => `${size} × ${count}`).join(' · ') || 'None'}</p>)}
          <p className="text-lime-300">{money(item.actualTotalCost)} total · {item.actualCostPerAcceptedPiece === null ? 'No accepted pieces' : `${money(item.actualCostPerAcceptedPiece)}/accepted piece`}</p>
          <p className="text-xs text-gray-400">Fabric {money(item.fabricCost)} · {item.workflow === 'independent' ? `estimated labour ${money(item.estimatedLabourCost || 0)} (no ledger earnings)` : `historical tailoring earnings ${money(item.earnedAmount)} · carried cutting cost ${money(item.carriedCost)}`} · extras {money(item.accessoriesCost + item.packagingCost + item.otherCost)}</p>
          {item.hasImages && <button type="button" disabled={proofLoading} onClick={() => void showProof(item.id)} className="mt-2 rounded border border-gray-700 px-3 py-2">View QC proof</button>}
        </article>) : <p className="text-gray-400">No actual receipts posted.</p>}
        {proofLoading && <p role="status">Loading receipt QC proof…</p>}
        {proof && <aside aria-label="Receipt QC proof" className="rounded-xl border border-gray-700 p-4"><div className="flex items-center justify-between gap-3"><p className="font-bold">{proof.productName} · {proof.date}</p><button type="button" onClick={() => setProof(null)}>Close proof</button></div><div className="mt-3 flex flex-wrap gap-4">{Object.entries(proof.imageUrls).map(([slot, url]) => url && <div key={slot}><p className="text-xs">{slot}</p><TailorProductImage name={`${proof.productName} ${slot} QC proof`} image={url} /></div>)}</div></aside>}
      </div>}
      </fieldset>
    </>}
    {receiving && canReceive && <div role="dialog" aria-modal="true" aria-label="Confirm production receipt" className="fixed inset-0 z-[100] overflow-y-auto bg-black/90 p-4">
      <form onSubmit={receive} className="mx-auto my-6 max-w-3xl space-y-4 rounded-xl border border-gray-700 bg-[#111] p-5">
        <div className="flex justify-between gap-3"><h3 className="text-lg font-black">Mark Received — {receiving.productName}</h3><button disabled={saving || pending} type="button" onClick={() => setReceiving(null)} className="rounded border border-gray-700 px-3 py-2">Close</button></div>
        {error && <p role="alert" className="text-rose-300">{error}</p>}
        {pending && <button type="button" disabled={saving} onClick={() => { if (retryRequest.current) void send(retryRequest.current) }} className="rounded border border-amber-500 px-3 py-2 text-amber-200">Retry exact save</button>}
        <fieldset disabled={saving || pending} className="space-y-4">
          <p className="text-sm text-amber-200">This receipt deducts only actual fabric. It does not create tasks, add finished stock or post wages. Finished stock is recorded separately after task QC approval.</p>
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="text-xs text-gray-400">Receipt date<input required type="date" className={inputClass} value={receipt.date} onChange={event => setReceipt(current => ({ ...current, date: event.target.value }))} /></label>
            <label className="text-xs text-gray-400">{receiving.fabricPlan?.[0] ? `${receiving.fabricPlan[0].fabricName} used this receipt (m)` : 'Actual fabric used this receipt (m)'}<input required type="number" min="0" step="0.001" className={inputClass} value={receipt.actualFabricMetres} onChange={event => setReceipt(current => ({ ...current, actualFabricMetres: event.target.value, confirmed: false }))} /></label>
            {receiving.fabricPlan?.[1] && <label className="text-xs text-gray-400">{receiving.fabricPlan[1].fabricName} used this receipt (m)<input required type="number" min="0" step="0.001" className={inputClass} value={actualSecondMetres} onChange={event => { setActualSecondMetres(event.target.value); setReceipt(current => ({ ...current, confirmed: false })) }} /></label>}
          </div>
          <div className="overflow-x-auto"><table className="w-full text-sm"><thead><tr><th>Size / remaining</th><th>Accepted</th><th>Rejected</th><th>Rework</th></tr></thead><tbody>{Object.keys(receiving.sizes).map(size => <tr key={size}><th>{size} / {remainingProductionSizes(receiving.sizes, receiving.acceptedSizes, receiving.rejectedSizes)[size]}</th>{(['accepted', 'rejected', 'rework'] as const).map(key => <td key={key} className="p-1"><input aria-label={`${key} ${size}`} type="number" min="0" max={remainingProductionSizes(receiving.sizes, receiving.acceptedSizes, receiving.rejectedSizes)[size]} step="1" className={inputClass} value={receipt[key][size] || ''} onChange={event => setReceipt(current => ({ ...current, [key]: { ...current[key], [size]: event.target.value } }))} /></td>)}</tr>)}</tbody></table></div>
          <p className="text-xs text-gray-400">QC photos are collected in Tasks, not in this fabric receipt.</p>
          <label className="block text-xs text-gray-400">Receipt notes<textarea className={inputClass} value={receipt.notes} onChange={event => setReceipt(current => ({ ...current, notes: event.target.value }))} /></label>
          <div className="rounded-lg border border-amber-900 p-3 text-sm">
            <p>Fabric deduction: {receipt.actualFabricMetres || '0'}m from {workspace?.fabrics.find(item => item.id === receiving.fabricId)?.name || 'batch fabric'} (Online fabric inventory)</p>
            {receiving.fabricPlan?.[1] && <p>Second fabric deduction: {actualSecondMetres || '0'}m from {receiving.fabricPlan[1].fabricName} (Online fabric inventory)</p>}
            <p>Finished outfit addition: None. Tasks and ledger earnings: unchanged.</p>
            <p className="text-xs text-gray-400">Rejected pieces and rework are not added to sellable stock. Historical stock is never replayed.</p>
          </div>
          <label className="flex items-start gap-3 text-sm text-amber-200"><input type="checkbox" checked={receipt.confirmed} onChange={event => setReceipt(current => ({ ...current, confirmed: event.target.checked }))} />I checked actual metres and received quantities. Deduct the recorded fabric exactly once, without changing tasks or finished stock.</label>
          <button type="submit" className="rounded-lg bg-[#cdfc4c] px-5 py-3 font-bold text-black">{saving ? 'Confirming…' : 'Confirm Received & fabric deduction'}</button>
        </fieldset>
      </form>
    </div>}
  </section>
}
