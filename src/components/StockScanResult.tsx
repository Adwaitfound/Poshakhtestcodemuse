'use client'

import { useEffect, useRef, useState } from 'react'
import { X, RefreshCw } from 'lucide-react'
import { createUuid } from '@/lib/create-uuid'
import PhysicalLabelsModal from './PhysicalLabelsModal'
import ScanThumb from './ScanThumb'
import { saveSaleHandoff } from '@/lib/scan-sale-handoff'
import { SIZE_ORDER } from '@/lib/utils'
import InvoicePicker, { invoicePayload } from './InvoicePicker'
import { canManageOfflineOperations, isScopedStoreAccount, isOperationsManager, teamOfflineStores, teamStockStores } from '@/lib/team-access'
import { MASTER_OFFLINE_PAUSED, OFFLINE_MAINTENANCE_MESSAGE } from '@/lib/offline-maintenance'
import { fabricTransferQuantities } from '@/lib/stock-transfer'
import StockPriceGuidance from './StockPriceGuidance'
import ScanStockInsight from './fc/ScanStockInsight'

const DEFAULT_ADD_SIZES: string[] = [...SIZE_ORDER]

export default function StockScanResult({ unit, productId, events = [], initialAction='inspect_stock', initialSize, initialQuantity, initialVariants, defaultDestination, fabric = false, sizes = DEFAULT_ADD_SIZES, initialInvoiceId = '', initialUnitCost = '', productImage, onClose }: { unit?: any; productId: string; events?: any[]; initialAction?:string; initialSize?: string; initialQuantity?: string; initialVariants?: Record<string, number>; defaultDestination?: string; fabric?: boolean; sizes?: string[]; initialInvoiceId?: string; initialUnitCost?: string; productImage?: string | null; onClose: () => void }) {
  const [snapshot, setSnapshot] = useState<any>(null)
  const [error, setError] = useState('')
  const [action, setAction] = useState(unit?.status === 'in_transit' && initialAction === 'inspect_stock' ? 'receive' : initialAction)
  const [destination, setDestination] = useState(defaultDestination || 'online')
  const [reason, setReason] = useState('')
  const [reference, setReference] = useState('')
  const [quantity, setQuantity] = useState(initialQuantity || String(unit?.current_quantity || 1))
  const [busy, setBusy] = useState(false)
  const [imageOpen, setImageOpen] = useState(false)
  const [message, setMessage] = useState('')
  const operationRef = useRef<{ signature: string; id: string } | null>(null)
  const [role, setRole] = useState('')
  const [canManageStock, setCanManageStock] = useState(false)
  const [teamStores, setTeamStores] = useState<string[] | null>(null)
  const [storeOnly, setStoreOnly] = useState(false)
  const [currentUnit, setCurrentUnit] = useState(unit)
  const [newLabels, setNewLabels] = useState<any[]>([])
  const [receiptSize, setReceiptSize] = useState(initialSize || unit?.size || 'quantity')
  const [sendCounts, setSendCounts] = useState<Record<string, number>>({})
  // Receipt quantities per size. Each piece gets its own barcode and label.
  const [addRows, setAddRows] = useState<Record<string, string>>(() => initialVariants
    ? Object.fromEntries(Object.entries(initialVariants).map(([size, count]) => [size, String(count)]))
    : initialSize ? { [initialSize]: !fabric && initialQuantity ? initialQuantity : '1' } : {})
  const [addSizes, setAddSizes] = useState<string[]>(() => Array.from(new Set([...sizes, ...Object.keys(initialVariants || {}), ...(initialSize ? [initialSize] : [])])))
  const [customSize, setCustomSize] = useState('')
  const [invoiceId, setInvoiceId] = useState(initialInvoiceId)
  const [unitCost, setUnitCost] = useState(initialUnitCost)
  const [purchase, setPurchase] = useState<any>(null)
  const [staffView, setStaffView] = useState(false)
  const [detailRefresh, setDetailRefresh] = useState(0)
  const [detailsLoading, setDetailsLoading] = useState(Boolean(unit?.barcode))
  const [detailsError, setDetailsError] = useState('')
  useEffect(() => {
    setPurchase(null)
    setDetailsError('')
    if (!currentUnit?.barcode) { setDetailsLoading(false); return }
    const barcode = currentUnit.barcode
    let active = true
    setDetailsLoading(true)
    void fetch(`/api/barcode/lookup?barcode=${encodeURIComponent(barcode)}`, { credentials: 'include', cache: 'no-store' })
      .then(async response => {
        const result = await response.json()
        if (!response.ok) throw new Error(result.error || 'Could not refresh scanned details')
        if (result.unit?.barcode !== barcode) throw new Error('Scanned stock details are unavailable. Refresh or scan this label again.')
        if (!active) return
        setCurrentUnit((previous: typeof unit) => previous?.barcode === barcode ? { ...previous, ...result.unit } : previous)
        setPurchase(result.purchase || null)
      }).catch(failure => { if (active) setDetailsError(failure instanceof Error ? failure.message : 'Could not refresh scanned details') })
      .finally(() => { if (active) setDetailsLoading(false) })
    return () => { active = false }
  }, [currentUnit?.barcode, currentUnit?.location_type, currentUnit?.location_id, currentUnit?.status, detailRefresh])
  const load = async () => {
    setError('')
    const response = await fetch(`/api/barcode/stock?productId=${encodeURIComponent(productId)}`, { credentials: 'include', cache: 'no-store' })
    const result = await response.json()
    if (!response.ok) throw new Error(result.error || 'Could not load stock')
    setSnapshot(result)
  }
  const refresh = async () => {
    setDetailRefresh(previous => previous + 1)
    await load()
  }
  useEffect(() => {
    void load().catch(failure => setError(failure.message))
    setRole('')
    setCanManageStock(false)
    void fetch('/api/auth/session', { credentials: 'include', cache: 'no-store' }).then(async response => {
      if (!response.ok) throw new Error('Could not verify stock permissions. Close and reopen this screen.')
      const result = await response.json()
      if (!result.user?.role) throw new Error('Sign in again before adding stock.')
      setRole(result.user.role)
      setCanManageStock(canManageOfflineOperations(result.user))
      setStoreOnly(isScopedStoreAccount(result.user))
      setTeamStores(isOperationsManager(result.user) ? teamStockStores(result.user) : teamOfflineStores(result.user))
    }).catch(failure => setError(failure.message))
  }, [productId])

  const isFabric = Boolean(currentUnit?.unit_type?.includes('fabric'))
  const classificationMismatch = Boolean(snapshot?.product?.classificationMismatch)
  // Fabric rolls are measured in meters with no size. FC/BR fabric ids have no catalogue product, so the prop is authoritative.
  const fabricAdd = !classificationMismatch && Boolean(fabric || isFabric || snapshot?.product?.type === 'fabric')
  // Readymades default to online. FC and BR staff cannot write to online, so they receive into their own store.
  const realAdmin = ['admin', 'owner'].includes(role)
  // Preview only: hides admin information and actions; the server still grants admin access.
  const isAdmin = realAdmin && !staffView
  const addStores = teamStores ? teamStores.filter(store => !fabricAdd || store !== 'fba') : (fabricAdd || role === 'fc' ? ['fc', 'br'] : ['online', 'fc', 'br'])
  const addDestination = addStores.includes(destination) ? destination : addStores[0]
  const sendStores = storeOnly ? teamStores || [] : ['online', 'fc', 'br', 'fba']
  const sendDestination = sendStores.includes(destination) ? destination : sendStores[0]
  const addVariants: Record<string, number> = Object.fromEntries(addSizes.map((size): [string, number] => [size, Math.floor(Number(addRows[size]) || 0)]).filter(([, count]) => count > 0))
  const addTotal = Object.values(addVariants).reduce((total, count) => total + count, 0)
  const partialSend = action === 'send' && !isFabric
  const sharedReadymade = Boolean(currentUnit?.metadata?.sharedReadymade) || Boolean(snapshot?.shared) || Boolean(snapshot?.pooled?.length)
  const sizeOf = (candidate: any) => candidate.size || 'quantity'
  // Units of this product at the same location that can be sent. The scanned unit comes first, then barcode order.
  const sendableUnits: any[] = partialSend && currentUnit && snapshot?.units
    ? snapshot.units
      .filter((candidate: any) => candidate.product_id === currentUnit.product_id
        && candidate.location_type === currentUnit.location_type
        && (candidate.location_id ?? null) === (currentUnit.location_id ?? null)
        && ['available', 'back_room', 'on_rack'].includes(candidate.status)
        && !String(candidate.unit_type || '').includes('fabric')
        && candidate.metadata?.stockExcludedUntilInspection !== true)
      .sort((a: any, b: any) => (a.barcode === currentUnit.barcode ? -1 : b.barcode === currentUnit.barcode ? 1 : String(a.barcode).localeCompare(String(b.barcode))))
    : []
  const sendSizes: string[] = Array.from(new Set(sendableUnits.map(sizeOf)))
  const sendMax = (size: string) => sendableUnits.filter((candidate: any) => sizeOf(candidate) === size).length
  const sendCount = (size: string) => Math.min(sendMax(size), sendCounts[size] ?? (size === sizeOf(currentUnit || {}) ? 1 : 0))
  const selectedBarcodes: string[] = sendSizes.flatMap((size: string) => sendableUnits.filter((candidate: any) => sizeOf(candidate) === size).slice(0, sendCount(size)).map((candidate: any) => candidate.barcode))
  const sellAt = (store: 'fc' | 'br') => {
    if (MASTER_OFFLINE_PAUSED) { setError(OFFLINE_MAINTENANCE_MESSAGE); return }
    saveSaleHandoff(localStorage, store, [currentUnit.barcode])
    localStorage.setItem('poshakh-store-mode', 'poshakhfc')
    localStorage.setItem('poshakh-offline-store', store)
    window.location.href = '/'
  }

  const confirm = async () => {
    if (!role) { setError('Stock permissions are not verified. Close and reopen this screen.'); return }
    if (currentUnit?.location_type === 'franchise') { setError('This stock location is archived and cannot be changed'); return }
    if (action === 'link_invoice') { await linkInvoice(); return }
    if ((!currentUnit && action !== 'add') || action === 'inspect_stock') return
    if (partialSend && selectedBarcodes.length === 0) { setError('Choose at least one unit to send'); return }
    if (action === 'send' && isFabric) {
      const plan = fabricTransferQuantities([currentUnit], Number(quantity))
      if ('error' in plan) { setError(plan.error); return }
    }
    if (action === 'add' && fabricAdd && !(Number(quantity) > 0)) { setError('Enter a positive quantity in meters'); return }
    if (action === 'add' && !fabricAdd && addTotal === 0) { setError('Enter a quantity for at least one size'); return }
    const purchase = action === 'add' && isAdmin ? invoicePayload(invoiceId, unitCost) : { payload: {} }
    if (purchase.error) { setError(purchase.error); return }
    const barcodes: string[] = partialSend ? selectedBarcodes : currentUnit && action !== 'add' ? [currentUnit.barcode] : []
    setBusy(true)
    setError('')
    setMessage('')
    // The receipt RPC requires a reference. Fall back to the reason, then to a dated default.
    const addReference = reference.trim() || reason.trim() || (isAdmin && invoiceId && invoiceId !== 'none' ? '' : `Manual stock add ${new Date().toISOString().slice(0, 10)}`)
    const payload = action === 'add'
      ? { action, productId, size: 'quantity', barcodes, locationType: addDestination, locationId: null, reason, reference: addReference, quantity: fabricAdd ? Number(quantity) : addTotal, variants: fabricAdd ? undefined : addVariants, ...purchase.payload }
      : { action, productId, size: receiptSize, barcodes, locationType: action === 'send' ? sendDestination : null, locationId: null, reason, reference, quantity: ['deduct'].includes(action) || action==='send' && currentUnit?.unit_type.includes('fabric') ? Number(quantity) : null, variants: undefined }
    const signature = JSON.stringify(payload)
    if (operationRef.current?.signature !== signature) operationRef.current = { signature, id: createUuid() }
    try {
      const response = await fetch('/api/inventory/operations', { method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...payload, operationId: operationRef.current.id }) })
      const result = await response.json()
      if (!response.ok) throw new Error(result.error || 'Operation was not confirmed')
      if (result.pending) {
        // Team stock waits for approval; labels print from Approvals once it is accepted.
        setAddRows({}); setUnitCost(''); setQuantity('')
        setAction('inspect_stock')
        setMessage(result.message || 'Sent for approval.')
        operationRef.current = null
        return
      }
      if (action === 'add') setNewLabels(result.units.map((created: any) => ({ barcode: created.barcode, itemName: created.item_name, size: created.size })))
      else {
        // Only units outside this request need labels (fabric cuts create new barcodes).
        const requested = new Set(payload.barcodes)
        const created = result.units.filter((item: any) => !requested.has(item.barcode))
        if (action === 'send' && created.length) setNewLabels(created.map((item: any) => ({ barcode: item.barcode, itemName: item.item_name, size: item.size })))
        const refreshed = result.units.find((item: any) => item.barcode === currentUnit.barcode) || result.units[0]
        // The operation response has no imageUrl or readymade flag, so keep the ones already loaded.
        setCurrentUnit({ ...refreshed, imageUrl: currentUnit.imageUrl, metadata: { ...currentUnit.metadata, ...refreshed.metadata } })
      }
      setSendCounts({})
      if (action === 'add') { setAddRows({}); setUnitCost('') }
      setAction('inspect_stock')
      setMessage(action === 'send' ? `Transfer sent: ${payload.barcodes.length} unit${payload.barcodes.length === 1 ? '' : 's'}. Destination must confirm receipt.` : 'Stock operation confirmed.')
      operationRef.current = null
      await refresh()
    } catch (failure) {
      setError((failure as Error).message)
    } finally { setBusy(false) }
  }

  const available = currentUnit && ['available', 'back_room', 'on_rack'].includes(currentUnit.status)
  const unlinkedUnits: any[] = (snapshot?.units || []).filter((candidate: any) => candidate.location_type !== 'franchise' && 'cost_status' in candidate && !candidate.purchase_invoice_id && Number(candidate.current_quantity) > 0 && !['sold', 'lost', 'finished'].includes(candidate.status))
  const linkPlaces: string[] = Array.from(new Set(unlinkedUnits.map((candidate: any) => String(candidate.location_type))))
  const linkPlace = linkPlaces.includes(destination) ? destination : linkPlaces[0] || ''
  const linkTargets: any[] = currentUnit && unlinkedUnits.some((candidate: any) => candidate.barcode === currentUnit.barcode)
    ? unlinkedUnits.filter((candidate: any) => candidate.barcode === currentUnit.barcode)
    : unlinkedUnits.filter((candidate: any) => candidate.location_type === linkPlace)
  const linkInvoice = async () => {
    if (!isAdmin) { setError('Only administrators can link purchase invoices'); return }
    if (!invoiceId || invoiceId === 'none') { setError('Choose the purchase invoice'); return }
    if (!linkTargets.length) { setError('No unlinked labels to link'); return }
    setBusy(true); setError(''); setMessage('')
    try {
      const response = await fetch('/api/purchase-invoices', { method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'link_units', invoiceId, barcodes: linkTargets.map((candidate: any) => candidate.barcode), ...(unitCost.trim() !== '' ? { unitCost: Number(unitCost) } : {}) }) })
      const result = await response.json()
      if (!response.ok) throw new Error(result.error || 'Could not link stock')
      setMessage(`${result.linked} label${result.linked === 1 ? '' : 's'} linked to the invoice.`)
      setAction('inspect_stock'); setUnitCost('')
      await refresh()
    } catch (failure) { setError((failure as Error).message) } finally { setBusy(false) }
  }
  return (
    <div role="dialog" aria-modal="true" aria-label="Stock lookup and actions" className="fixed inset-0 z-[90] overflow-y-auto bg-black/90 p-4">
      <div className="mx-auto max-w-3xl space-y-5 rounded-lg bg-gray-900 p-4">
        {(currentUnit?.imageUrl || productImage) && <button type="button" aria-label="Open larger image" onClick={() => setImageOpen(true)} className="block w-full cursor-zoom-in"><ScanThumb src={currentUnit?.imageUrl || productImage} alt={currentUnit?.item_name || snapshot?.product?.name || ''} fit="contain" className="h-48 w-full sm:h-72" /></button>}
        {imageOpen && (currentUnit?.imageUrl || productImage) && (
          <div role="dialog" aria-modal="true" aria-label="Product image" onClick={() => setImageOpen(false)} className="fixed inset-0 z-[100] flex cursor-zoom-out items-center justify-center bg-black/95 p-2">
            <img src={currentUnit?.imageUrl || productImage || ''} alt={currentUnit?.item_name || snapshot?.product?.name || ''} className="max-h-full max-w-full object-contain" />
            <button type="button" aria-label="Close image" onClick={() => setImageOpen(false)} className="absolute right-3 top-3 flex h-11 w-11 items-center justify-center rounded-full bg-gray-900/80 text-white"><X className="h-6 w-6" /></button>
          </div>
        )}
        <div className="flex items-start justify-between gap-3"><div className="flex min-w-0 items-center gap-3"><div className="min-w-0"><h2 className="text-lg font-bold text-white">{snapshot?.product?.name || currentUnit?.item_name || 'Stock lookup'}</h2>{currentUnit && <p className="break-all text-xs text-emerald-200">{currentUnit.barcode} · {currentUnit.size || 'One size'} · {currentUnit.location_type.toUpperCase()} · {currentUnit.status}</p>}</div></div><button type="button" disabled={busy} aria-label="Close stock lookup" onClick={onClose} className="flex h-11 w-11 shrink-0 items-center justify-center text-white"><X className="h-5 w-5" /></button></div>
        {realAdmin && <div className="flex items-center justify-between gap-3 rounded-lg border border-emerald-900 p-1 text-xs"><span className="pl-2 text-emerald-300">{staffView ? 'This is what staff see' : 'See this screen as'}</span><div role="group" aria-label="Preview as" className="flex">{([['Admin view', false], ['Staff view', true]] as const).map(([label, value]) => <button key={label} type="button" aria-pressed={staffView === value} onClick={() => { setStaffView(value); setAction('inspect_stock') }} className={`min-h-10 rounded-md px-3 font-bold ${staffView === value ? 'bg-lime-400 text-emerald-950' : 'text-emerald-200'}`}>{label}</button>)}</div></div>}
        {(() => {
          const rate = Number(currentUnit ? currentUnit.sellingPrice : snapshot?.product?.sellingPrice)
          const price = classificationMismatch || !Number.isFinite(rate) ? 0 : rate
          const perMetre = fabricAdd || isFabric
          const money = (value: number | null | undefined) => value === null || value === undefined ? '—' : `₹${Math.round(Number(value)).toLocaleString('en-IN')}`
          return (
            <div className="space-y-3">
              {classificationMismatch && <div role="alert" className="space-y-2 rounded-lg border border-amber-700 bg-amber-950/40 p-3 text-sm text-amber-100"><p className="font-semibold">Item category and barcode type do not match. The location counts and selling price are hidden; selling and stock actions are blocked until an administrator reconciles this stock.</p>{(snapshot?.product?.mismatchSummary || []).map((group:any,index:number)=><p key={index} className="text-xs">{group.count} {group.unitType} barcode{group.count===1?'':'s'} at {String(group.locationType).toUpperCase()} · {Number(group.quantity).toLocaleString('en-IN')} {group.unit}</p>)}</div>}
              <p className="text-2xl font-extrabold text-lime-300">{currentUnit && (detailsLoading || detailsError) ? <span className="text-base text-amber-300">{detailsLoading ? 'Refreshing selling price...' : 'Selling price unavailable'}</span> : price > 0 ? `${money(price)}${perMetre ? ' / m' : ''}` : <span className="text-base text-amber-300">Selling price not set</span>}<span className="ml-2 text-xs font-normal text-emerald-200">selling price</span></p>
              {purchase && isAdmin && !classificationMismatch && (
                <details className="group rounded-xl border border-amber-700 bg-gray-950/50 text-amber-100"><summary className="flex min-h-12 cursor-pointer list-none items-center justify-between gap-3 px-3 text-sm font-bold [&::-webkit-details-marker]:hidden"><span>🔒 Purchase &amp; margin</span><span className="text-xs font-normal opacity-80">{purchase.costStatus === 'pending' ? 'cost pending' : purchase.marginPct != null ? `${purchase.marginPct}% margin` : ''}{purchase.paymentStatus === 'overdue' ? ' · invoice overdue' : ''} ▾</span></summary>
                <dl className="grid grid-cols-2 gap-x-4 gap-y-2 border-t border-amber-800 p-3 text-xs text-emerald-200 sm:grid-cols-4">
                  <div><dt>Vendor</dt><dd className="text-sm font-bold text-white">{purchase.vendorName || (purchase.costStatus === 'opening' ? 'Opening stock' : '—')}</dd></div>
                  <div><dt>Invoice</dt><dd className="text-sm font-bold text-white">{purchase.invoiceCode || '—'}</dd></div>
                  <div><dt>{purchase.purchaseDate ? 'Purchase date' : 'Label made on'}</dt><dd className="text-sm font-bold text-white">{purchase.purchaseDate || (purchase.receivedOn ? String(purchase.receivedOn).slice(0, 10) : '—')}</dd></div>
                  <div><dt>Days since label made</dt><dd className="text-sm font-bold text-white">{purchase.daysInStock}</dd></div>
                  <div><dt>Purchase cost{perMetre ? ' / m' : ''}</dt><dd className={`text-sm font-bold ${purchase.costStatus === 'pending' ? 'text-amber-300' : 'text-white'}`}>{purchase.costStatus === 'pending' ? 'Cost pending' : money(purchase.unitCost)}{purchase.costSource === 'item' && <span className="block text-[10px] font-normal text-emerald-300">from item (opening stock)</span>}</dd></div>
                  <div><dt>Margin</dt><dd className="text-sm font-bold text-white">{purchase.margin === null ? '—' : `${money(purchase.margin)} (${purchase.marginPct}%)`}</dd></div>
                  {purchase.invoiceCode && <div><dt>Invoice payment</dt><dd className={`text-sm font-bold ${purchase.paymentStatus === 'overdue' ? 'text-red-300' : 'text-white'}`}>{({ paid: 'Paid', part_paid: 'Part-paid', unpaid: 'Unpaid', overdue: 'Overdue' } as Record<string, string>)[purchase.paymentStatus] || '—'}{purchase.balance > 0 ? ` · ${money(purchase.balance)} due ${purchase.dueDate}` : ''}</dd></div>}
                </dl></details>
              )}
            </div>
          )
        })()}
        {!MASTER_OFFLINE_PAUSED && available && !classificationMismatch && ['fc', 'br'].includes(currentUnit.location_type) && <button type="button" onClick={() => sellAt(currentUnit.location_type)} className="min-h-12 w-full rounded-lg bg-lime-400 px-4 text-sm font-bold text-emerald-950">Start a bill with this item at {currentUnit.location_type.toUpperCase()}</button>}
        {!MASTER_OFFLINE_PAUSED && available && !classificationMismatch && currentUnit.location_type === 'online' && sharedReadymade && <div className="grid grid-cols-2 gap-2">{(['fc', 'br'] as const).map(store => <button key={store} type="button" onClick={() => sellAt(store)} className="min-h-12 rounded-lg bg-lime-400 px-4 text-sm font-bold text-emerald-950">Sell at {store.toUpperCase()}</button>)}</div>}
        {productId && !classificationMismatch && currentUnit?.location_type !== 'franchise' && <ScanStockInsight productId={productId} storeId={currentUnit?.location_type} size={currentUnit?.size || ''} staffPreview={staffView} />}
        {available && currentUnit?.barcode && ['fc', 'br', 'online', 'fba'].includes(currentUnit.location_type) && <StockPriceGuidance barcode={currentUnit.barcode} storeId={currentUnit.location_type} unit={isFabric ? 'metres' : 'pieces'} />}
        <div className="flex items-center justify-between"><h3 className="font-bold text-white">Stock by location</h3><button type="button" title="Refresh stock and selling price" aria-label="Refresh stock" onClick={() => void refresh().catch(failure => setError(failure.message))} className="flex h-11 w-11 items-center justify-center text-emerald-200"><RefreshCw className="h-4 w-4" /></button></div>
        {!classificationMismatch && <><div className="hidden overflow-x-auto sm:block"><table className="w-full text-left text-xs text-emerald-100"><thead><tr>{['Location', 'Size', 'Physical', 'Free units', 'Reserved', 'Incoming'].map(label => <th key={label} className="p-2">{label}</th>)}</tr></thead><tbody>{snapshot?.locations?.map((row: any, index: number) => <tr key={index} className="border-t border-emerald-900"><td className="p-2">{row.location}</td><td className="p-2">{row.size === 'quantity' ? 'One size' : row.size}</td><td className="p-2">{row.physical}</td><td className="p-2">{row.available}</td><td className="p-2">{row.reserved}</td><td className="p-2">{row.incoming}</td></tr>)}</tbody></table></div>
        <div className="sm:hidden">{snapshot?.locations?.map((row: any, index: number) => <div key={index} className="border-b border-emerald-900 py-3"><p className="mb-2 break-words text-sm font-bold text-white">{row.location} · {row.size === 'quantity' ? 'One size' : row.size}</p><dl className="grid grid-cols-4 gap-2 text-xs text-emerald-200">{[['Physical',row.physical],['Free',row.available],['Reserved',row.reserved],['Incoming',row.incoming]].map(([label,value]) => <div key={label}><dt>{label}</dt><dd className="mt-1 text-base font-bold text-white">{value}</dd></div>)}</dl></div>)}</div>
        {snapshot?.pooled?.length > 0 && <div><h3 className="mb-2 font-bold text-white">Shared Readymades: FC + BR + Online</h3>{snapshot.pooled.map((pool: any) => <p key={pool.size} className={`py-1 text-sm ${pool.conflict ? 'text-red-300' : 'text-emerald-200'}`}>{pool.size === 'quantity' ? 'One size' : pool.size}: {pool.physical} total · {pool.reserved} committed · {pool.available} available · {pool.unlocated} location unverified{pool.conflict ? ' · Barcode count exceeds stock; reconciliation required' : ''}</p>)}</div>}
        {snapshot?.trackedOnly && <p className="text-xs text-amber-200">Location counts cover registered units only. Unlabeled stock is not verified.</p>}</>}
        {events.length > 0 && <details open className="border-t border-emerald-900 pt-3 text-sm text-emerald-200"><summary className="cursor-pointer font-bold">Movement history</summary>{events.slice(0,20).map((event,index) => { const place = (name?: string | null) => name && name.length <= 3 ? name.toUpperCase() : name || ''; const from = place(event.from_location_name); const to = place(event.to_location_name); return <div key={event.id || index} className="break-words border-b border-emerald-950 py-2 text-xs"><p><span className="font-bold capitalize text-white">{String(event.event_type || '').replaceAll('_', ' ')}</span> · {new Date(event.occurred_at).toLocaleString('en-IN')}{(from || to) ? ` · ${from}${to && to !== from ? ` → ${to}` : ''}` : ''}</p>{(event.customer_name || event.order_number) ? <p className="mt-1 text-sm font-semibold text-lime-200">{event.event_type === 'sold' && event.customer_name ? `Sold to ${event.customer_name}` : event.customer_name}{event.order_number ? `${event.customer_name ? ' · ' : ''}Order ${event.order_number}` : ''}</p> : event.event_type === 'sold' ? <p className="mt-1 text-amber-300">Customer / order number not recorded for this sale</p> : event.reference_label ? <p className="mt-1">{event.reference_label}</p> : null}</div> })}</details>}
        {!unit && snapshot?.units?.length>0 && <select aria-label="Physical unit" value={currentUnit?.barcode || ''} onChange={event=>{const selected=snapshot.units.find((candidate:any)=>candidate.barcode===event.target.value);setCurrentUnit(selected);setQuantity(String(selected?.current_quantity || 1));setReceiptSize(selected?.size || 'quantity');setAction('inspect_stock')}} className="min-h-12 w-full rounded-lg border border-emerald-700 bg-gray-950 px-3 text-white"><option value="">Select a registered piece or roll</option>{snapshot.units.filter((candidate:any)=>Number(candidate.current_quantity)>0 || candidate.status==='sold').map((candidate:any)=><option key={candidate.barcode} value={candidate.barcode}>{candidate.location_type.toUpperCase()} · {candidate.size || 'One size'} · {candidate.status} · {candidate.barcode}</option>)}</select>}
        {currentUnit?.location_type === 'franchise' ? <p className="text-sm text-amber-200">Archived stock: historical details only. Stock changes are no longer available.</p> : <div className="space-y-3 border-t border-emerald-800 pt-4"><label className="block text-sm text-emerald-200">Stock action<select aria-label="Stock action" value={action} disabled={busy || classificationMismatch} onChange={event => setAction(event.target.value)} className="mt-2 min-h-12 w-full rounded-lg border border-emerald-700 bg-gray-950 px-3 text-white"><option value="inspect_stock">Check stock</option>{['admin','owner','fc'].includes(role) && !currentUnit && <option value="add">Add new stock (new pieces, new labels)</option>}{available && <option value="send">Send transfer</option>}{currentUnit?.status === 'in_transit' && <option value="receive">Confirm received at {currentUnit.location_type.toUpperCase()}</option>}{currentUnit?.status === 'sold' && <option value="return">Receive return</option>}{currentUnit?.status === 'inspection' && <option value="inspect">Approve inspection</option>}{available && canManageStock && !staffView && <option value="deduct">Stock correction / loss</option>}{isAdmin && unlinkedUnits.length > 0 && <option value="link_invoice">Link existing stock to a purchase invoice</option>}</select></label>
          {action === 'link_invoice' && isAdmin && <div className="space-y-2">
            {!(currentUnit && linkTargets.length === 1 && linkTargets[0].barcode === currentUnit.barcode) && linkPlaces.length > 1 && <select aria-label="Stock to link" value={linkPlace} onChange={event => setDestination(event.target.value)} className="min-h-12 w-full rounded-lg border border-emerald-700 bg-gray-950 px-3 text-white">{linkPlaces.map(place => <option key={place} value={place}>Unlinked stock at {place.toUpperCase()}</option>)}</select>}
            <p className="text-sm text-emerald-200">{currentUnit && linkTargets.length === 1 && linkTargets[0].barcode === currentUnit.barcode ? `This piece (${currentUnit.barcode}) will be linked.` : `${linkTargets.length} unlinked label${linkTargets.length === 1 ? '' : 's'} at ${linkPlace.toUpperCase()} will be linked.`}</p>
            <InvoicePicker allowNone={false} invoiceId={invoiceId} onInvoiceChange={setInvoiceId} unitCost={unitCost} onUnitCostChange={setUnitCost} costUnit={fabricAdd ? 'metre' : 'piece'} />
          </div>}
          {action === 'send' && partialSend && sendableUnits.length > 0 && <div className="space-y-2 rounded-lg border border-emerald-800 p-3">
            <div className="flex items-center justify-between gap-2"><p className="text-sm font-bold text-white">Units to send from {currentUnit.location_type.toUpperCase()}</p><button type="button" disabled={busy} onClick={() => setSendCounts(Object.fromEntries(sendSizes.map(size => [size, sendMax(size)])))} className="min-h-11 px-2 text-xs font-bold text-lime-300">Send all</button></div>
            {sendSizes.map(size => <label key={size} className="flex items-center justify-between gap-3 text-sm text-emerald-100"><span>{size === 'quantity' ? 'One size' : size} · {sendMax(size)} available</span><input aria-label={`Units to send, ${size === 'quantity' ? 'one size' : size}`} type="number" inputMode="numeric" min={0} max={sendMax(size)} value={sendCount(size)} disabled={busy} onChange={event => setSendCounts(previous => ({ ...previous, [size]: Math.min(sendMax(size), Math.max(0, Math.floor(Number(event.target.value) || 0))) }))} className="min-h-12 w-24 rounded-lg border border-emerald-700 bg-gray-950 px-3 text-right text-white" /></label>)}
            <p className="text-xs text-lime-300">Sending {selectedBarcodes.length} of {sendableUnits.length} available units</p>
          </div>}
          {['send','add'].includes(action) && <select aria-label="Stock destination" value={action === 'add' ? addDestination : sendDestination} onChange={event => setDestination(event.target.value)} className="min-h-12 w-full rounded-lg border border-emerald-700 bg-gray-950 px-3 text-white">{(action==='send' ? sendStores : addStores).map(store => <option key={store} value={store}>{store.toUpperCase()}</option>)}</select>}
          {action === 'add' && isAdmin && <InvoicePicker invoiceId={invoiceId} onInvoiceChange={setInvoiceId} unitCost={unitCost} onUnitCostChange={setUnitCost} costUnit={fabricAdd ? 'metre' : 'piece'} />}
          {action === 'add' && role === 'fc' && <p className="text-xs text-emerald-200">{canManageStock ? 'Operations manager stock is added immediately.' : 'Staff stock waits for approval.'} Only an admin can link a purchase invoice or enter purchase costs.</p>}
          {action === 'return' && <input aria-label="Original bill ID" value={reference} onChange={event => setReference(event.target.value)} placeholder="Original bill ID" className="min-h-12 w-full rounded-lg border border-emerald-700 bg-gray-950 px-3 text-white" />}
          {action === 'add' && !fabricAdd && <div className="space-y-2 rounded-lg border border-emerald-800 p-3">
            <p className="text-sm font-bold text-white">Quantity by size</p>
            <p className="text-xs text-emerald-200">Each piece gets its own barcode and label, printed after confirming.</p>
            {addSizes.map(size => <label key={size} className="flex items-center justify-between gap-3 text-sm text-emerald-100"><span>{size}</span><input aria-label={`Quantity ${size}`} type="number" inputMode="numeric" min={0} max={500} value={addRows[size] ?? ''} placeholder="0" disabled={busy} onChange={event => setAddRows(previous => ({ ...previous, [size]: event.target.value }))} className="min-h-12 w-24 rounded-lg border border-emerald-700 bg-gray-950 px-3 text-right text-white" /></label>)}
            <div className="flex gap-2"><input aria-label="Other size" value={customSize} onChange={event => setCustomSize(event.target.value)} placeholder="Other size, e.g. 3M" className="min-h-12 min-w-0 flex-1 rounded-lg border border-emerald-700 bg-gray-950 px-3 text-white" /><button type="button" disabled={busy || !customSize.trim()} onClick={() => { const size = customSize.trim(); if (!addSizes.includes(size)) setAddSizes(previous => [...previous, size]); setCustomSize('') }} className="min-h-12 px-3 text-sm font-bold text-lime-300 disabled:opacity-50">Add size</button></div>
            <p className="text-xs text-lime-300">{addTotal} piece{addTotal === 1 ? '' : 's'} · {addTotal} label{addTotal === 1 ? '' : 's'}</p>
          </div>}
          {(action === 'add' && fabricAdd || ['deduct','send'].includes(action) && currentUnit?.unit_type.includes('fabric')) && <input aria-label="Stock quantity" type="number" min="0.001" step="0.001" value={quantity} onChange={event => setQuantity(event.target.value)} className="min-h-12 w-full rounded-lg border border-emerald-700 bg-gray-950 px-3 text-white" />}
          {action !== 'inspect_stock' && <><input aria-label="Reason or receipt reference" value={reason} onChange={event => setReason(event.target.value)} placeholder="Reason or receipt reference" className="min-h-12 w-full rounded-lg border border-emerald-700 bg-gray-950 px-3 text-white" /><button type="button" disabled={busy || !snapshot || (partialSend && selectedBarcodes.length === 0)} onClick={() => void confirm()} className="min-h-12 w-full rounded-lg bg-lime-400 text-sm font-bold text-emerald-950 disabled:opacity-50">{busy ? 'Confirming...' : 'Confirm stock action'}</button></>}
        </div>}
        {detailsError && <p role="alert" className="text-sm text-red-300">{detailsError}</p>}
        {error && <p role="alert" className="text-sm text-red-300">{error}</p>}{message && <p role="status" className="text-sm text-lime-300">{message}</p>}
      </div>
      {newLabels.length > 0 && <div className="relative z-[100]"><PhysicalLabelsModal labels={newLabels} onClose={() => setNewLabels([])} /></div>}
    </div>
  )
}