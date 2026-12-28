'use client'

import { useEffect, useRef, useState } from 'react'
import { Plus, Printer, X } from 'lucide-react'
import { physicalBarcode } from '@/lib/barcode-identity'
import PhysicalLabelsModal, { type PhysicalLabel } from './PhysicalLabelsModal'
import { onlineVariantSku } from '@/lib/online-sku'
import FabricSellingSettings, { type FabricSellingProfile, type FabricSellingUnit } from './FabricSellingSettings'

type Unit = FabricSellingUnit & { sku?: string; size?: string }

export default function PrintLabelsModal({ item, items, onClose, defaultLocationType, onDataChanged }: any) {
  const products = useRef<any[]>(items?.length ? items : item ? [item] : []).current
  const [location, setLocation] = useState(defaultLocationType || 'online')
  const [copies, setCopies] = useState(1)
  const [units, setUnits] = useState<Unit[]>([])
  const [labels, setLabels] = useState<PhysicalLabel[]>([])
  const [operationBusy, setBusy] = useState(false)
  const [fabricBusy, setFabricBusy] = useState(false)
  const busy = operationBusy || fabricBusy
  const [loaded, setLoaded] = useState(false)
  const [error, setError] = useState('')
  const [fabricProfiles, setFabricProfiles] = useState<FabricSellingProfile[] | null>(null)
  const pendingRef = useRef(new Map<string, { labels: any[]; registered: Unit[] }>())
  const fabricOnly = products.length > 0 && products.every(product => String(product.type || product.itemType).toLowerCase() === 'fabric')
  const productIds = (product: any): string[] => Array.from(new Set([product.productId || product.id, ...(defaultLocationType ? [product.sourceFabricId] : [])].filter(Boolean)))
  const productForUnit = (unit: Unit) => products.find(product => productIds(product).includes(unit.product_id))

  const refresh = async () => {
    const ids = Array.from(new Set(products.flatMap(productIds)))
    const results = await Promise.all(ids.map(async productId => {
      const response = await fetch(`/api/inventory/units?productId=${encodeURIComponent(productId)}&includeEvents=0`, { credentials: 'include', cache: 'no-store' })
      const result = await response.json()
      if (!response.ok) throw new Error(result.error || 'Could not load existing labels')
      return result.units || []
    }))
    setUnits(Array.from(new Map(results.flat().filter((unit: Unit) => ['online','fc','br','fba'].includes(unit.location_type)).map((unit: Unit) => [unit.barcode, unit])).values()))
    setLoaded(true)
  }

  useEffect(() => {
    void refresh().catch(failure => setError(failure.message))
  }, [])

  const registerMissing = async (selected = products, profiles = fabricProfiles): Promise<Unit[]> => {
      if(location==='all')throw new Error('Choose Online, FC or BR to create new labels. All locations is for reprinting existing labels.')
      if (!profiles && selected.some(product => String(product.type || product.itemType).toLowerCase() === 'fabric')) throw new Error('Load fabric selling lengths before creating labels.')
      const key = JSON.stringify({ location, products: selected.map(product => product.productId || product.id), profiles })
      if (!pendingRef.current.has(key)) {
        const requested: any[] = []
        for (const product of selected) {
          const productId = product.productId || product.id
          const isFabric = String(product.type || product.itemType).toLowerCase() === 'fabric'
          const breakdown = product.stockBreakdown || product.stock_breakdown || product.sizeBreakdown || {}
          const variants = isFabric ? [['', Number(product.currentLength ?? product.stockMeters ?? 0)]]
            : Object.keys(breakdown).length ? Object.entries(breakdown)
              : [[defaultLocationType ? '' : 'quantity', Number(product.quantity || 0)]]
          for (const [size, stock] of variants) {
            const registered = units.filter(unit => productIds(product).includes(unit.product_id) && !['sold', 'dispatched', 'lost', 'finished'].includes(unit.status)
              && (defaultLocationType ? unit.location_type === location : ['online', 'fc', 'br'].includes(unit.location_type))
              && (isFabric || String(unit.size || 'quantity') === String(size || 'quantity')))
            const tracked = registered.reduce((total, unit) => total + (isFabric ? Number(unit.current_quantity) : 1), 0)
            const missing = Math.max(0, Number(stock) - tracked)
            const selling = profiles?.find(profile => profile.product_id === productId)
            const fixedLength = isFabric && selling?.mode === 'fixed' ? Number(selling.length) : 0
            const count = isFabric ? fixedLength ? Math.min(500, Math.floor((Math.round(missing * 1000)) / Math.round(fixedLength * 1000))) : (missing > 0 ? 1 : 0) : Math.min(copies, Math.floor(missing))
            for (let index = 0; index < count; index++) requested.push({
              barcode: physicalBarcode(), productId, itemName: product.name || product.itemName,
              sku: (!defaultLocationType && location === 'online' ? onlineVariantSku(product, String(size)) : null) || product.sku || null, size: isFabric ? null : size || null,
              unitType: isFabric ? fixedLength ? 'fabric_cut' : 'fabric_roll' : defaultLocationType ? 'accessory' : 'outfit',
              originalQuantity: isFabric ? fixedLength || missing : 1, unitOfMeasure: isFabric ? 'm' : 'piece',
              locationType: location, locationName: location === 'fc' ? 'Poshakh FC' : location === 'br' ? 'Poshakh BR' : 'Online Warehouse',
            })
            const remainder = isFabric && fixedLength ? (Math.round(missing * 1000) - count * Math.round(fixedLength * 1000)) / 1000 : 0
            if (remainder > 0) requested.push({
              barcode: physicalBarcode(), productId, itemName: product.name || product.itemName, sku: product.sku || null,
              size: null, unitType: 'fabric_roll', originalQuantity: remainder, unitOfMeasure: 'm',
              locationType: location, locationName: location === 'fc' ? 'Poshakh FC' : location === 'br' ? 'Poshakh BR' : 'Online Warehouse',
            })
          }
        }
        if (!requested.length) return []
        pendingRef.current.set(key, { labels: requested, registered: [] })
      }
      const pending = pendingRef.current.get(key)!
      while (pending.registered.length < pending.labels.length) {
        const batch = pending.labels.slice(pending.registered.length, pending.registered.length + 500)
        const response = await fetch('/api/inventory/units/bulk-register', { method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ labels: batch }) })
        const result = await response.json()
        if (!response.ok) throw new Error(result.error || 'No labels were registered')
        if (!Array.isArray(result.registered) || result.registered.length !== batch.length) throw new Error('Registered labels were not returned. Retry preparing labels.')
        pending.registered.push(...result.registered)
      }
      pendingRef.current.delete(key)
      return pending.registered
  }

  const createMissing = async () => {
    setBusy(true)
    setError('')
    try {
      const registered = await registerMissing()
      if (!registered.length) throw new Error('Stock is already labelled or empty. Reprint existing labels instead.')
      setLabels(registered.map(unit => ({ barcode: unit.barcode, itemName: unit.item_name, size: unit.size, sku: unit.sku })))
      await refresh()
      await onDataChanged?.()
    } catch (failure) {
      setError((failure as Error).message)
    } finally {
      setBusy(false)
    }
  }

  const isActive=(unit:Unit)=>!['sold','dispatched','lost','finished'].includes(unit.status)
  const existingAtLocation=units.filter(unit=>unit.location_type===location && isActive(unit))
  const existingAnywhere=units.filter(unit=>isActive(unit) && (!defaultLocationType || unit.location_type===defaultLocationType))
  const countsByLocation=['online','fc','br','fba'].map(store=>({store,count:units.filter(unit=>unit.location_type===store && isActive(unit)).length})).filter(entry=>entry.count>0)
  const existing=location==='all' ? existingAnywhere : existingAtLocation
  const reprintExisting = async () => {
    setBusy(true)
    setError('')
    try {
      const updates = new Map<string, { itemName: string; sku?: string; barcodes: string[] }>()
      for (const unit of existing) {
        const product = productForUnit(unit)
        if (!product?.name?.trim()) continue
        const current = updates.get(unit.product_id) || { itemName: product.name.trim(), sku: !defaultLocationType && product.onlineSkus?.length ? undefined : product.sku || undefined, barcodes: [] }
        current.barcodes.push(unit.barcode)
        updates.set(unit.product_id, current)
      }
      for (const [productId, update] of updates) {
        for (let offset = 0; offset < update.barcodes.length; offset += 500) {
          const response = await fetch('/api/inventory/units', {
            method: 'PATCH', credentials: 'include', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ action: 'sync_product_name', productId, itemName: update.itemName, sku: update.sku, barcodes: update.barcodes.slice(offset, offset + 500) }),
          })
          const result = await response.json().catch(() => ({}))
          if (!response.ok) throw new Error(result.error || 'Could not update registered label names')
        }
      }
      setLabels(existing.map(unit => {
        const product = productForUnit(unit)
        return { barcode: unit.barcode, itemName: product?.name?.trim() || unit.item_name, size: unit.size, sku: (!defaultLocationType && unit.location_type === 'online' && product ? onlineVariantSku(product, unit.size || '') : null) || product?.sku || unit.sku, locationName: unit.location_type.toUpperCase() }
      }))
      await refresh()
      await onDataChanged?.()
    } catch (failure) {
      setError((failure as Error).message)
    } finally {
      setBusy(false)
    }
  }
  return (
    <>
      <div role="dialog" aria-modal="true" aria-label="Physical stock labels" className="fixed inset-0 z-[70] flex items-center justify-center bg-black/80 p-4">
        <div className="max-h-[90dvh] w-full max-w-lg space-y-4 overflow-y-auto rounded-lg border border-emerald-800 bg-gray-900 p-5">
          <div className="flex items-center justify-between"><h3 className="text-lg font-bold text-white">Physical stock labels</h3><button type="button" disabled={busy} aria-label="Close labels" onClick={onClose} className="flex h-11 w-11 items-center justify-center text-emerald-200"><X className="h-5 w-5" /></button></div>
          {!defaultLocationType && <div role="group" aria-label="Label location" className="flex gap-2">{['all','online','fc','br'].map(store => <button key={store} type="button" disabled={busy} aria-pressed={location === store} onClick={() => { setLocation(store); setFabricProfiles(null); pendingRef.current.clear() }} className={`min-h-11 flex-1 rounded-lg border text-sm font-bold ${location === store ? 'border-lime-400 bg-lime-400 text-emerald-950' : 'border-emerald-700 text-emerald-200'}`}>{store==='all' ? 'ALL' : store.toUpperCase()}</button>)}</div>}
          {products.some(product => String(product.type || product.itemType).toLowerCase() !== 'fabric') && <label className="flex items-center justify-between gap-3 text-sm text-emerald-200">New labels per size<input type="number" min="1" max="500" disabled={busy} value={copies} onChange={event => { setCopies(Math.max(1, Math.min(500, Number(event.target.value) || 1))); pendingRef.current.clear() }} className="min-h-11 w-20 rounded-lg border border-emerald-700 bg-gray-950 px-3 text-white" /></label>}
          {location !== 'all' && products.some(product => String(product.type || product.itemType).toLowerCase() === 'fabric') && <fieldset disabled={operationBusy || !loaded}><FabricSellingSettings key={location} storeId={location}
            products={products.filter(product => String(product.type || product.itemType).toLowerCase() === 'fabric').map(product => ({ id: product.productId || product.id, name: product.name || product.itemName, sellingPrice: Number(product.sellingPrice), sourceFabricId: product.sourceFabricId, stockQuantity: product.currentLength ?? product.stockMeters }))}
            units={units} onProfiles={setFabricProfiles}
            onRegisterMissing={(productId, profile) => registerMissing(products.filter(product => (product.productId || product.id) === productId), [profile])}
            onChanged={async () => { await refresh(); await onDataChanged?.(); pendingRef.current.clear() }}
            onBusyChange={setFabricBusy}
            onLabels={units => setLabels(units.map(unit => ({ barcode: unit.barcode, itemName: productForUnit(unit)?.name?.trim() || unit.item_name })))} /></fieldset>}
          {(!fabricOnly || location === 'all') && <div><p className="text-sm text-emerald-200">{existing.length} registered labels {location==='all' ? 'across locations' : `at ${location.toUpperCase()}`}</p>{countsByLocation.length>0 && <p className="text-xs text-emerald-400">Existing: {countsByLocation.map(entry=>`${entry.store.toUpperCase()} ${entry.count}`).join(' · ')}</p>}{location==='all' && <p className="text-xs text-amber-300">To create labels for stock that has no barcode yet, select ONLINE, FC or BR first.</p>}</div>}
          {error && <p role="alert" className="text-sm text-red-300">{error}</p>}
          {(location === 'all' || products.some(product => String(product.type || product.itemType).toLowerCase() !== 'fabric')) && <>
            <button type="button" disabled={busy || !loaded || location==='all' || !fabricProfiles && products.some(product => String(product.type || product.itemType).toLowerCase() === 'fabric')} onClick={() => void createMissing()} className="flex min-h-12 w-full items-center justify-center gap-2 rounded-lg bg-lime-400 text-sm font-bold text-emerald-950 disabled:opacity-50"><Plus className="h-4 w-4" />{busy ? 'Registering...' : 'Create missing labels'}</button>
            <button type="button" disabled={busy || !existing.length} onClick={() => void reprintExisting()} className="flex min-h-12 w-full items-center justify-center gap-2 rounded-lg border border-emerald-700 text-sm font-bold text-emerald-200 disabled:opacity-50"><Printer className="h-4 w-4" />{busy ? 'Updating names…' : `Reprint existing labels${existing.length ? ` (${existing.length})` : ''}`}</button>
          </>}
          {!defaultLocationType && (!fabricOnly || location === 'all') && <a href="/barcode-replacements" className="block min-h-11 pt-2 text-center text-xs font-bold text-lime-300 underline">Open full replacement-label batch</a>}
        </div>
      </div>
      {labels.length > 0 && <PhysicalLabelsModal labels={labels} onClose={() => setLabels([])} />}
    </>
  )
}