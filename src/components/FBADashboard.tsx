'use client'

import { fbaStandardVariants, type OnlineSkuVariant, type OnlineSkuChannel } from '@/lib/online-sku'

import React, { useEffect, useState, useCallback, useRef } from 'react'
import { supabase } from '@/lib/supabase'
import { createUuid } from '@/lib/create-uuid'
import PhysicalLabelsModal from './PhysicalLabelsModal'

type FbaRow = {
  id: string
  data: {
    name?: string
    sku?: string
    itemType?: string
    imageUrl?: string
    quantity?: number | string
    stockMeters?: number | string
    stockBreakdown?: Record<string, number | string>
    sellingPrice?: number | string
    costPerMeter?: number | string
    createdAt?: string
  }
  updated_at?: string
}

type AmazonAfnOrder = {
  id: string
  orderNumber?: string | null
  amazonOrderId?: string | null
  outfitName?: string | null
  sku?: string | null
  size?: string | null
  quantity?: number | null
  status?: string | null
  orderTotal?: number | null
  stockDeductedAt?: string | null
  createdAt?: string | null
}

const SIZE_ORDER = ['XS', 'S', 'M', 'L', 'XL', 'XXL', '3XL', 'FREE']

type ManualEntryForm = {
  name: string
  sku: string
  sizes: Record<string, string>
}

function ManualFBAEntry({ onSaved }: { onSaved: () => void }) {
  const [open, setOpen] = useState(false)
  const [fabrics, setFabrics] = useState<{ id: string; name: string; sku: string; stockBreakdown: Record<string, number> | null; type: string }[]>([])
  const [form, setForm] = useState<ManualEntryForm>({ name: '', sku: '', sizes: {} })
  const [saving, setSaving] = useState(false)
  const [err, setErr] = useState('')
  const [selectedFabricId, setSelectedFabricId] = useState('')
  const [receiptReference,setReceiptReference] = useState('')
  const [receiptLabels,setReceiptLabels] = useState<any[]>([])
  const receiptRef = useRef<{signature:string;id:string}|null>(null)

  useEffect(() => {
    if (!open) return
    supabase.from('fabrics')
      .select('id, name, sku, stockBreakdown, type')
      .not('type', 'eq', 'fabric')
      .order('name')
      .then(({ data }) => setFabrics((data || []) as typeof fabrics))
  }, [open])

  const handleFabricSelect = (id: string) => {
    setSelectedFabricId(id)
    const f = fabrics.find(x => x.id === id)
    if (f) setForm({ name: f.name, sku: f.sku || '', sizes: {} })
  }

  const handleSave = async () => {
    setSaving(true); setErr('')
    try {
      const totalQty = Object.values(form.sizes).reduce((s, v) => s + (parseInt(v) || 0), 0)
      if (!selectedFabricId || !receiptReference.trim()) { setErr('Select the catalogue product and enter a receipt reference'); setSaving(false); return }
      if (totalQty === 0) { setErr('Enter at least 1 piece'); setSaving(false); return }

      const initialBd: Record<string, number> = {}
      for (const [size, val] of Object.entries(form.sizes)) {
        const n = parseInt(val) || 0
        if (n > 0) initialBd[size] = n
      }

      const payload = {action:'add',productId:selectedFabricId,locationType:'fba',quantity:totalQty,variants:initialBd,reference:receiptReference.trim()}
      const signature = JSON.stringify(payload)
      if (receiptRef.current?.signature!==signature) receiptRef.current={signature,id:createUuid()}
      const response = await fetch('/api/inventory/operations',{method:'POST',credentials:'include',headers:{'Content-Type':'application/json'},body:JSON.stringify({...payload,operationId:receiptRef.current.id})})
      const result = await response.json()
      if (!response.ok) throw new Error(result.error || 'FBA receipt was not confirmed')
      setReceiptLabels(result.units.map((unit:any)=>({barcode:unit.barcode,itemName:unit.item_name,size:unit.size || undefined})))
      receiptRef.current=null
      setReceiptReference('')

      setOpen(false)
      setForm({ name: '', sku: '', sizes: {} })
      setSelectedFabricId('')
      onSaved()
    } catch (e) {
      setErr((e as Error).message)
    }
    setSaving(false)
  }

  if (!open) {
    return (
      <>
      <button
        onClick={() => setOpen(true)}
        className="self-start sm:self-auto px-4 py-2 bg-orange-800 hover:bg-orange-700 text-orange-100 text-sm font-bold rounded-xl transition border border-orange-600/40"
      >
        + Receive FBA Stock
      </button>
      {receiptLabels.length>0 && <PhysicalLabelsModal labels={receiptLabels} onClose={()=>setReceiptLabels([])} />}
      </>
    )
  }

  return (
    <div className="bg-orange-950/60 border border-orange-600/40 rounded-2xl p-4 sm:p-5 space-y-4">
      <div className="flex items-center justify-between">
        <h3 className="font-bold text-orange-100 text-sm">Receive FBA stock</h3>
        <button onClick={() => setOpen(false)} className="text-orange-400 hover:text-white text-xs">✕ Cancel</button>
      </div>
      <input aria-label="FBA receipt reference" value={receiptReference} onChange={event=>setReceiptReference(event.target.value)} placeholder="Receipt or opening-balance reference" className="min-h-11 w-full rounded-lg border border-orange-700 bg-black px-3 text-sm text-white" />

      <div>
        <label className="text-xs font-bold text-orange-300 uppercase block mb-1">Pick from Inventory</label>
        <select
          className="w-full p-2 bg-black/40 text-orange-100 rounded-xl border border-orange-700/40 text-sm"
          value={selectedFabricId}
          onChange={e => handleFabricSelect(e.target.value)}
        >
          <option value="">-- Select item --</option>
          {fabrics.map(f => <option key={f.id} value={f.id}>{f.name} {f.sku ? `(${f.sku})` : ''}</option>)}
        </select>
      </div>

      <div className="grid grid-cols-2 gap-3">
        <div>
          <label className="text-xs font-bold text-orange-300 uppercase block mb-1">Name</label>
          <input
            className="w-full p-2 bg-black/40 text-orange-100 rounded-xl border border-orange-700/40 text-sm"
            value={form.name} onChange={e => setForm(f => ({ ...f, name: e.target.value }))}
            placeholder="Item name"
          />
        </div>
        <div>
          <label className="text-xs font-bold text-orange-300 uppercase block mb-1">SKU</label>
          <input
            className="w-full p-2 bg-black/40 text-orange-100 rounded-xl border border-orange-700/40 text-sm"
            value={form.sku} onChange={e => setForm(f => ({ ...f, sku: e.target.value }))}
            placeholder="SKU"
          />
        </div>
      </div>

      <div>
        <label className="text-xs font-bold text-orange-300 uppercase block mb-2">Qty by Size</label>
        <div className="grid grid-cols-4 sm:grid-cols-8 gap-2">
          {SIZE_ORDER.map(size => (
            <div key={size} className="text-center">
              <p className="text-[10px] text-orange-300/70 font-bold mb-1">{size}</p>
              <input
                type="number" min="0"
                className="w-full p-1.5 bg-black/40 text-orange-100 rounded-lg border border-orange-700/40 text-sm text-center"
                value={form.sizes[size] || ''}
                onChange={e => setForm(f => ({ ...f, sizes: { ...f.sizes, [size]: e.target.value } }))}
                placeholder="0"
              />
            </div>
          ))}
        </div>
      </div>

      {err && <p className="text-red-300 text-xs">{err}</p>}

      <button
        onClick={handleSave} disabled={saving}
        className="w-full py-3 bg-orange-600 hover:bg-orange-500 text-white font-bold rounded-xl text-sm disabled:opacity-50 transition"
      >
        {saving ? 'Saving…' : '✓ Add to FBA Inventory'}
      </button>
    </div>
  )
}

export default function FBADashboard({ userProfile: _userProfile, skuVariants = [], skuChannels = [] }: {
  userProfile: { id?: string; name?: string; role?: string }
  skuVariants?: OnlineSkuVariant[]
  skuChannels?: OnlineSkuChannel[]
}) {
  const [items, setItems] = useState<FbaRow[]>([])
  const [orders, setOrders] = useState<AmazonAfnOrder[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [search, setSearch] = useState('')
  const [fabricImageMap, setFabricImageMap] = useState<Record<string, string>>({})

  const loadData = useCallback(async () => {
    setError('')
    try {
      const [{ data: invRows, error: invErr }, { data: ordRows, error: ordErr }, { data: fabricRows }] = await Promise.all([
        supabase.from('fba_inventory').select('id, data, updated_at').order('updated_at', { ascending: false }),
        supabase
          .from('production_orders')
          .select('id, orderNumber, amazonOrderId, outfitName, sku, size, quantity, status, orderTotal, stockDeductedAt, createdAt, fulfillmentChannel, platform')
          .eq('platform', 'Amazon')
          .eq('fulfillmentChannel', 'AFN')
          .order('createdAt', { ascending: false })
          .limit(50),
        supabase.from('fabrics').select('sku, imageUrl').not('imageUrl', 'is', null),
      ])
      if (invErr) throw new Error(invErr.message)
      if (ordErr) throw new Error(ordErr.message)
      setItems((invRows || []) as FbaRow[])
      setOrders((ordRows || []) as AmazonAfnOrder[])
      // Build SKU → imageUrl map for FBA items that have no imageUrl in their data
      const imgMap: Record<string, string> = {}
      for (const f of (fabricRows || []) as { sku?: string | null; imageUrl?: string | null }[]) {
        if (f.sku && f.imageUrl) imgMap[f.sku.trim().toUpperCase()] = f.imageUrl
      }
      setFabricImageMap(imgMap)
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to load FBA data')
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    loadData()
    const handler = () => loadData()
    window.addEventListener('fba-data-changed', handler)
    return () => window.removeEventListener('fba-data-changed', handler)
  }, [loadData])

  const filtered = items.filter(r => {
    if (!search.trim()) return true
    const q = search.toLowerCase()
    return (
      String(r.data?.name || '').toLowerCase().includes(q) ||
      String(r.data?.sku || '').toLowerCase().includes(q) ||
      fbaStandardVariants(r.data, skuVariants, skuChannels).some(variant => `${variant.sku} ${variant.product_title}`.toLowerCase().includes(q))
    )
  })

  const totalPieces = items.reduce((sum, r) => {
    const bd = r.data?.stockBreakdown
    if (bd && typeof bd === 'object') {
      return sum + Object.values(bd).reduce((a, v) => a + (parseInt(String(v)) || 0), 0)
    }
    return sum + (parseInt(String(r.data?.quantity ?? 0)) || 0)
  }, 0)

  const totalSkus = items.length
  const recentDeductions = orders.filter(o => o.stockDeductedAt).length

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div>
          <h1 className="text-2xl sm:text-3xl font-bold text-orange-300">🚚 Amazon FBA Dashboard</h1>
          <p className="text-xs sm:text-sm text-orange-200/80 mt-1">Stock held in Amazon&rsquo;s warehouses. AFN orders auto-deduct from here.</p>
        </div>
        <div className="flex items-center gap-2">
          <ManualFBAEntry onSaved={loadData} />
          <button
            onClick={loadData}
            className="self-start sm:self-auto px-4 py-2 bg-orange-700 hover:bg-orange-600 text-white text-sm font-bold rounded-xl transition"
          >
            ↻ Refresh
          </button>
        </div>
      </div>

      {/* Summary cards */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        <div className="bg-orange-900/30 border border-orange-600/40 rounded-2xl p-4">
          <p className="text-xs uppercase tracking-wide text-orange-300/80 font-semibold">SKUs in FBA</p>
          <p className="text-3xl font-bold text-orange-100 mt-1">{totalSkus}</p>
        </div>
        <div className="bg-orange-900/30 border border-orange-600/40 rounded-2xl p-4">
          <p className="text-xs uppercase tracking-wide text-orange-300/80 font-semibold">Total Pieces / Units</p>
          <p className="text-3xl font-bold text-orange-100 mt-1">{totalPieces}</p>
        </div>
        <div className="bg-orange-900/30 border border-orange-600/40 rounded-2xl p-4">
          <p className="text-xs uppercase tracking-wide text-orange-300/80 font-semibold">Recent AFN Deductions</p>
          <p className="text-3xl font-bold text-orange-100 mt-1">{recentDeductions}</p>
        </div>
      </div>

      {error && <div className="bg-red-900/40 border border-red-600/50 text-red-200 text-sm rounded-xl p-3">{error}</div>}

      {/* Inventory */}
      <div className="bg-black/40 border border-orange-700/30 rounded-2xl p-4 sm:p-5">
        <div className="flex items-center justify-between gap-3 mb-3">
          <h2 className="text-lg font-bold text-orange-200">FBA Inventory</h2>
          <input
            type="text"
            placeholder="Search by name or SKU..."
            value={search}
            onChange={e => setSearch(e.target.value)}
            className="bg-black/60 border border-orange-700/40 text-orange-100 placeholder-orange-300/40 text-xs rounded-lg px-3 py-1.5 w-44 sm:w-56 focus:outline-none focus:border-orange-500"
          />
        </div>

        {loading ? (
          <p className="text-orange-300/70 text-sm">Loading…</p>
        ) : filtered.length === 0 ? (
          <p className="text-orange-300/70 text-sm">
            {items.length === 0
              ? 'No FBA inventory yet. Use "Send to Amazon FBA" on any item in Inventory to add stock here.'
              : 'No items match your search.'}
          </p>
        ) : (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
            {filtered.map(r => {
              const d = r.data || {}
              const bd = d.stockBreakdown as Record<string, number | string> | undefined
              const bdEntries = bd
                ? SIZE_ORDER
                    .filter(s => s in (bd || {}))
                    .map(s => [s, parseInt(String(bd[s])) || 0] as const)
                    .filter(([, n]) => n > 0)
                : []
              const totalQty = bd
                ? Object.values(bd).reduce((a, v) => a + (parseInt(String(v)) || 0), 0)
                : (parseInt(String(d.quantity ?? 0)) || 0)
              const imgSrc = d.imageUrl || (d.sku ? fabricImageMap[(d.sku as string).trim().toUpperCase()] : undefined)
              return (
                <div key={r.id} className="bg-orange-950/40 border border-orange-700/30 rounded-xl p-3 flex gap-3">
                  {imgSrc ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img src={imgSrc} alt={d.name || 'item'} className="w-16 h-16 rounded-lg object-cover bg-black/40" />
                  ) : (
                    <div className="w-16 h-16 rounded-lg bg-black/40 flex items-center justify-center text-orange-400/40 text-xs">No img</div>
                  )}
                  <div className="flex-1 min-w-0">
                    <p className="text-sm font-bold text-orange-100 truncate">{d.name || 'Unnamed'}</p>
                    {d.sku && <p className="text-[11px] text-orange-300/70 font-mono truncate">FBA seller SKU: {d.sku}</p>}
                    {fbaStandardVariants(d, skuVariants, skuChannels).map(variant => <p key={variant.sku} className="text-[11px] text-lime-300 font-mono">Standard: {variant.sku} · {variant.size}</p>)}
                    <p className="text-xs text-orange-200/80 mt-0.5">{totalQty} {d.itemType === 'Fabric' ? 'm' : 'pcs'}</p>
                    {bdEntries.length > 0 && (
                      <div className="flex flex-wrap gap-1 mt-1.5">
                        {bdEntries.map(([s, n]) => (
                          <span key={s} className="text-[10px] bg-orange-800/40 border border-orange-600/40 text-orange-100 rounded px-1.5 py-0.5">
                            {s}:{n}
                          </span>
                        ))}
                      </div>
                    )}
                  </div>
                </div>
              )
            })}
          </div>
        )}
      </div>

      {/* Recent AFN orders */}
      <div className="bg-black/40 border border-orange-700/30 rounded-2xl p-4 sm:p-5">
        <h2 className="text-lg font-bold text-orange-200 mb-3">Recent Amazon FBA (AFN) Orders</h2>
        {loading ? (
          <p className="text-orange-300/70 text-sm">Loading…</p>
        ) : orders.length === 0 ? (
          <p className="text-orange-300/70 text-sm">No FBA orders yet.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="min-w-full text-xs sm:text-sm">
              <thead>
                <tr className="text-left text-orange-300/80 border-b border-orange-700/30">
                  <th className="py-2 pr-3 font-semibold">Order #</th>
                  <th className="py-2 pr-3 font-semibold">Item</th>
                  <th className="py-2 pr-3 font-semibold">SKU</th>
                  <th className="py-2 pr-3 font-semibold">Size</th>
                  <th className="py-2 pr-3 font-semibold">Qty</th>
                  <th className="py-2 pr-3 font-semibold">Status</th>
                  <th className="py-2 pr-3 font-semibold">Stock Deducted</th>
                </tr>
              </thead>
              <tbody>
                {orders.map(o => (
                  <tr key={o.id} className="border-b border-orange-900/30">
                    <td className="py-2 pr-3 text-orange-100 font-mono">{o.orderNumber || o.amazonOrderId || '—'}</td>
                    <td className="py-2 pr-3 text-orange-100">{o.outfitName || '—'}</td>
                    <td className="py-2 pr-3 text-orange-200/80 font-mono">{o.sku || '—'}</td>
                    <td className="py-2 pr-3 text-orange-200/80">{o.size || '—'}</td>
                    <td className="py-2 pr-3 text-orange-100">{o.quantity ?? '—'}</td>
                    <td className="py-2 pr-3 text-orange-200/80">{o.status || '—'}</td>
                    <td className="py-2 pr-3 text-orange-200/80">
                      {o.stockDeductedAt ? new Date(o.stockDeductedAt).toLocaleString() : <span className="text-orange-400/60">pending</span>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  )
}
