'use client'
import React, { useEffect, useRef, useState } from 'react'
import { createUuid } from '@/lib/create-uuid'
import { compressImage } from '@/lib/utils'
import { colourStockTotals, commonProductNames, matchesProductName, suggestedVariationName, validVariationPhoto, variationQuantity, type ColourStockItem, type OfflineStockGroup, type VariationDraft } from '@/lib/offline-colour-stock'
import ProductCategorySelect from '../ProductCategorySelect'
import InvoicePicker from '../InvoicePicker'

interface Member {
  id: string
  colourName: string
  price: string
  isNew: boolean
  sizes?: string
  imageUrl?: string
  opening?: string
  openingSizes?: Record<string, string>
}
interface OpeningLabel { barcode: string; item_name: string; size: string | null }
interface Props {
  storeId: string
  canCreateTypes?: boolean
  canManagePurchase?: boolean
  groupId?: string
  initialDraft?: VariationDraft
  fabrics: ColourStockItem[]
  onClose: (saved?: boolean) => void
  onSaved: (labels?: OpeningLabel[]) => Promise<void>
  onReceive?: (item: ColourStockItem, receipt?: VariationDraft['receipt']) => void
}
const input = 'w-full rounded-lg border border-emerald-700 bg-emerald-950 px-3 py-2 text-sm text-white'

export default function ColourGroupEditor({ storeId, groupId, initialDraft, fabrics, onClose, onSaved, onReceive, canCreateTypes = false, canManagePurchase = false }: Props) {
  const [id] = useState(() => groupId || createUuid())
  const [draftMember] = useState<Member | null>(() => initialDraft ? {
    id: createUuid(), colourName: initialDraft.variationName, price: initialDraft.sellingPrice, isNew: true,
    opening: initialDraft.receipt.quantity,
    ...(initialDraft.imageUrl ? { imageUrl: initialDraft.imageUrl } : {}),
  } : null)
  const [name, setName] = useState(initialDraft?.productName || '')
  const [price, setPrice] = useState(initialDraft?.sellingPrice || '')
  const [notes, setNotes] = useState('')
  const [image, setImage] = useState('')
  const [version, setVersion] = useState<number | null>(null)
  const [members, setMembers] = useState<Member[]>([])
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [preview, setPreview] = useState(false)
  const [selected, setSelected] = useState('')
  const [category, setCategory] = useState(initialDraft?.itemType || 'Fabric')
  const [checked, setChecked] = useState<string[]>([])
  const [receiveId, setReceiveId] = useState('')
  const [invoiceId, setInvoiceId] = useState(initialDraft?.receipt.invoiceId || '')
  const [unitCost, setUnitCost] = useState(initialDraft?.receipt.unitCost || '')
  const [ready, setReady] = useState(false)
  // Snapshot the stock list as it was when the editor opened. Returning from
  // the camera (or a background stock refresh) passes a new `fabrics` array;
  // that must never reload the group and wipe typed variation text/photos.
  const initialFabricsRef = useRef(fabrics)
  const loadedForRef = useRef<string | null>(null)

  useEffect(() => {
    const loadKey = `${storeId}:${groupId || 'new'}`
    if (loadedForRef.current === loadKey) return
    let active = true
    async function load() {
      try {
        const response = await fetch(`/api/fc/stock-groups?storeId=${storeId}`, { cache: 'no-store', credentials: 'include' })
        const result = await response.json()
        if (!response.ok) throw new Error(result.error || 'Could not load product groups')
        if (!active) return
        if (groupId) {
          const group: OfflineStockGroup | undefined = result.groups.find((row: OfflineStockGroup) => row.id === groupId)
          if (!group) throw new Error('Product group not found; refresh the stock page')
          if (!group.item_type) throw new Error('Apply the product variations SQL migration before editing groups')
          setCategory(group.item_type)
          setName(group.name); setPrice(String(group.selling_price)); setNotes(group.notes); setImage(group.image_url); setVersion(group.version)
          setInvoiceId(group.purchase_invoice_id || '')
          setUnitCost(group.purchase_unit_cost == null ? '' : String(group.purchase_unit_cost))
          setMembers([...initialFabricsRef.current.filter(item => item.stockGroupId === groupId).map(item => ({
            id: item.id, colourName: item.colourName || '', price: item.colourPriceOverride == null ? '' : String(item.colourPriceOverride), isNew: false,
          })), ...(draftMember ? [draftMember] : [])])
        } else if (draftMember) setMembers([draftMember])
        loadedForRef.current = loadKey
        setReady(true)
        setLoading(false)
      } catch (failure) {
        if (active) { setError(failure instanceof Error ? failure.message : 'Could not load product groups'); setLoading(false) }
      }
    }
    void load()
    return () => { active = false }
    // Load once per store/group only. `fabrics` and `draftMember` are read
    // from the opening snapshot above; depending on them here reset the form
    // (typed variation name/price/photo) on every background stock refresh,
    // including the refresh triggered by returning from the camera.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [storeId, groupId])

  const fabric = category === 'Fabric'
  const available = fabrics.filter(item => (item.itemType || 'Fabric') === category && (!item.stockGroupId || item.stockGroupId === groupId)
    && !members.some(member => member.id === item.id))
    .sort((a, b) => (a.name || '').localeCompare(b.name || ''))
  const totals = colourStockTotals(members.map(member => ({
    ...fabrics.find(item => item.id === member.id), id: member.id, itemType: category,
    sellingPrice: Number(member.price || price),
    ...(member.isNew && canManagePurchase ? fabric
      ? { stockMeters: Number(member.opening || 0) }
      : { stockBreakdown: (member.sizes || '').trim()
        ? Object.fromEntries((member.sizes || '').split(',').map(size => size.trim()).filter(Boolean).map(size => [size, Number(member.openingSizes?.[size] || 0)]))
        : { quantity: Number(member.opening || 0) } }
      : {}),
  })))
  const matches = available.filter(item => matchesProductName(item.name || '', name))
  const suggestions = commonProductNames(fabrics, category)
  const addExisting = (ids: string[]) => {
    const additions = available.filter(item => ids.includes(item.id)).map(item => ({
      id: item.id, colourName: suggestedVariationName(item.name || '', name),
      price: item.sellingPrice ? String(item.sellingPrice) : '', isNew: false,
    }))
    setMembers(previous => [...previous, ...additions])
    setChecked([]); setSelected('')
  }
  const change = (index: number, patch: Partial<Member>) => setMembers(previous => previous.map((member, n) => n === index ? { ...member, ...patch } : member))
  // Async updates (camera/gallery photo compression) target the variation by
  // id, not list position, so the photo lands on the right variation even if
  // the list changes while the photo is being processed.
  const changeById = (memberId: string, patch: Partial<Member>) => setMembers(previous => previous.map(member => member.id === memberId ? { ...member, ...patch } : member))
  const validate = () => {
    if (!ready) throw new Error('Product groups could not be loaded. Close and retry after checking setup.')
    if (!name.trim() || name.trim().length > 120 || !Number.isFinite(Number(price)) || Number(price) <= 0) throw new Error('Enter a product name and positive default selling price')
    if (!members.length || members.length > 100) throw new Error('Add 1 to 100 variations')
    const colours = members.map(member => member.colourName.trim().toLowerCase())
    if (colours.some(colour => !colour || colour.length > 60) || new Set(colours).size !== colours.length) throw new Error('Every variation needs a unique name (1 to 60 characters). Rename duplicates or unnamed items using their photos; they will not be merged.')
    if (members.some(member => member.price !== '' && (!Number.isFinite(Number(member.price)) || Number(member.price) <= 0))) throw new Error('Variation price overrides must be positive, or blank to use the default')
    if (members.some(member => member.imageUrl !== undefined && !validVariationPhoto(member.imageUrl))) throw new Error('Choose a valid variation photo (maximum 2 MB after compression)')
    if (canManagePurchase && unitCost !== '' && (!invoiceId || !Number.isFinite(Number(unitCost))
      || Number(unitCost) < 0 || Number(unitCost) > 10000000
      || Math.abs(Math.round(Number(unitCost) * 100) - Number(unitCost) * 100) >= 1e-7)) throw new Error('Choose an invoice and enter a valid purchase cost with up to 2 decimal places')
    if (!fabric && members.some(member => {
      const sizes = (member.sizes || '').split(',').map(size => size.trim()).filter(Boolean)
      return sizes.length > 20 || sizes.some(size => size.length > 40 || ['__proto__', 'constructor', 'prototype'].includes(size))
        || new Set(sizes.map(size => size.toLowerCase())).size !== sizes.length
    })) throw new Error('Use up to 20 unique sizes (1 to 40 characters each), separated by commas')
    if (canManagePurchase) {
      let totalPieces = 0
      for (const member of members.filter(row => row.isNew)) {
        const sizes = fabric ? [] : (member.sizes || '').split(',').map(size => size.trim()).filter(Boolean)
        const amounts = sizes.length ? sizes.map(size => member.openingSizes?.[size] || '') : [member.opening || '']
        for (const value of amounts) {
          const amount = Number(value)
          if (!value.trim() || !Number.isFinite(amount) || amount < 0
            || (fabric ? amount > 1000000 || Math.abs(Math.round(amount * 1000) - amount * 1000) >= 1e-7
              : !Number.isSafeInteger(amount) || amount > 500)) throw new Error(fabric
                ? 'Enter opening metres for each new variation (use 0 if none; up to 3 decimals)'
                : 'Enter a whole opening quantity for every new variation size (use 0 if none)')
          if (!fabric) totalPieces += amount
        }
      }
      if (totalPieces > 500) throw new Error('Receive at most 500 pieces in one group')
    }
  }
  const save = async () => {
    setError(''); setBusy(true)
    try {
      validate()
      const response = await fetch('/api/fc/stock-groups', { method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id, storeId, name, itemType: category, sellingPrice: Number(price), notes, imageUrl: image, version,
          ...(canManagePurchase ? { purchase: { invoiceId: invoiceId || null, unitCost: unitCost === '' ? null : Number(unitCost) } } : {}),
          ...(canManagePurchase ? { opening: members.filter(member => member.isNew).map(member => {
            const sizes = (member.sizes || '').split(',').map(size => size.trim()).filter(Boolean)
            return fabric ? { id: member.id, quantity: Number(member.opening) }
              : { id: member.id, variants: sizes.length
                ? Object.fromEntries(sizes.map(size => [size, Number(member.openingSizes?.[size])]))
                : { quantity: Number(member.opening) } }
          }) } : {}),
          members: members.map(member => ({ id: member.id, colourName: member.colourName.trim(), isNew: member.isNew, sellingPriceOverride: member.price === '' ? null : Number(member.price),
            ...(member.imageUrl !== undefined ? { imageUrl: member.imageUrl } : {}),
            ...(member.isNew && !fabric ? { sizes: (member.sizes || '').split(',').map(size => size.trim()).filter(Boolean) } : {}) })) }),
      })
      const result = await response.json()
      if (!response.ok) throw new Error(result.error || 'Could not save product group')
      // Remember the saved version even if refreshing the stock list fails.
      setVersion(result.group.version)
      setMembers(previous => previous.map(member => ({ ...member, isNew: false })))
      await onSaved(result.units || [])
      onClose(true)
      const receive = members.find(member => member.id === receiveId)
      if (receive && onReceive) onReceive({ id: receive.id, name: `${name.trim()} - ${receive.colourName.trim()}`, itemType: category,
        ...(!fabric && receive.isNew ? { stockBreakdown: Object.fromEntries((receive.sizes || '').split(',').map(size => size.trim()).filter(Boolean).map(size => [size, 0])) } : {}) },
        { quantity: receive.id === draftMember?.id ? initialDraft?.receipt.quantity || '' : '', invoiceId, unitCost })
    } catch (failure) { setError(failure instanceof Error ? failure.message : 'Could not save product group') }
    finally { setBusy(false) }
  }

  return <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/80 p-3">
    <section role="dialog" aria-modal="true" aria-label="Product variations" className="max-h-[90vh] w-full max-w-3xl space-y-4 overflow-auto rounded-2xl border border-emerald-700 bg-emerald-950 p-4 text-white">
      <div className="flex items-center justify-between gap-3"><h2 className="text-lg font-bold">{groupId ? 'Manage variations' : 'Group existing items / new product group'}</h2><button type="button" disabled={busy} onClick={() => onClose()} className="rounded-lg border border-emerald-700 px-3 py-2">Close</button></div>
      {error && <p role="alert" className="rounded-lg bg-red-950 p-3 text-sm text-red-200">{error}</p>}
      {loading ? <p>Loading product groups...</p> : <>
        <p className="text-xs text-emerald-200">Group by colour, print or design. Existing stock, costs, invoices and barcode links are retained. {canManagePurchase ? 'Enter opening stock for each new variation; use 0 if none.' : 'An administrator can receive stock for new variations.'}</p>
        <fieldset disabled={busy || preview || !ready} className="space-y-3">
          <ProductCategorySelect label="Group category" value={category} disabled={!!groupId || members.length > 0} onChange={value => { setCategory(value); setChecked([]); setSelected('') }} canCreate={canCreateTypes} options={fabrics.map(item => item.itemType || 'Fabric')} className={input} />
          <label className="block text-xs">Product name<input aria-label="Group product name" value={name} onChange={event => { setName(event.target.value); setChecked([]) }} maxLength={120} className={input} placeholder="Malai Cotton / Maheshwari Suit Set" /></label>
          {!groupId && suggestions.length > 0 && <div className="flex flex-wrap gap-2"><p className="w-full text-xs text-emerald-200">Common names (suggestions only):</p>{suggestions.map(value => <button key={value} type="button" onClick={() => { setName(value); setChecked([]) }} className="rounded-lg border border-emerald-700 px-2 py-1 text-xs">{value}</button>)}</div>}
          <label className="block text-xs">Default selling price / {fabric ? 'metre' : 'piece or set'}<input aria-label="Group default selling price" type="number" min="0.01" step="0.01" value={price} onChange={event => setPrice(event.target.value)} className={input} /></label>
          {fabric && Number(price) > 0 && <p className="text-xs text-lime-200">Default per 2.5 metres: ₹{(Number(price) * 2.5).toLocaleString('en-IN', { maximumFractionDigits: 2 })}</p>}
          {canManagePurchase && <div className="space-y-2">
            <p className="text-xs text-emerald-200">Optional group purchase defaults. These prefill future stock receipts; existing stock and invoice links are not changed.</p>
            <InvoicePicker allowNone={false} required={false} invoiceId={invoiceId} onInvoiceChange={value => { setInvoiceId(value); if (!value) setUnitCost('') }}
              unitCost={unitCost} onUnitCostChange={setUnitCost} costUnit={fabric ? 'metre' : 'piece'} />
          </div>}
          <label className="block text-xs">Product description<textarea value={notes} onChange={event => setNotes(event.target.value)} maxLength={2000} className={input} /></label>
          <label className="block text-xs">Product photo<input type="file" accept="image/*" className={input} onChange={async event => {
            const file = event.target.files?.[0]
            if (!file) return
            setBusy(true); setError('')
            try { setImage(await compressImage(file)) } catch (failure) { setError(failure instanceof Error ? failure.message : 'Could not load photo') }
            finally { setBusy(false) }
          }} /></label>
          {image && <div className="flex items-center gap-3"><img src={image} alt={name} className="h-16 w-16 rounded-lg object-cover" /><button type="button" onClick={() => setImage('')} className="text-xs text-red-200">Remove product photo</button></div>}
          {name.trim() && <div className="space-y-2 rounded-xl border border-emerald-700 p-3">
            <p className="text-sm font-bold">{matches.length} matching existing items</p>
            <p className="text-xs text-emerald-200">Select matches to suggest variation names. Duplicate or blank names must be clarified before saving. Existing prices are kept as overrides.</p>
            <div className="flex gap-2"><button type="button" onClick={() => setChecked(matches.map(item => item.id))} className="rounded border border-emerald-600 px-2 py-1 text-xs">Select all matches</button><button type="button" onClick={() => setChecked([])} className="rounded border border-emerald-600 px-2 py-1 text-xs">Clear selection</button></div>
            <div className="grid max-h-72 grid-cols-2 gap-2 overflow-auto sm:grid-cols-3">{matches.map(item => <label key={item.id} className="rounded-lg border border-emerald-800 p-2 text-xs">
              <input type="checkbox" aria-label={`Group ${item.name} ${item.id}`} checked={checked.includes(item.id)} onChange={event => setChecked(previous => event.target.checked ? [...previous, item.id] : previous.filter(id => id !== item.id))} />
              {item.imageUrl && <img src={item.imageUrl} alt={item.name} className="my-1 h-20 w-full rounded object-cover" />}
              <span className="block">{item.name}</span><span className="block text-emerald-200">{fabric ? `${item.stockMeters || 0} m` : `${variationQuantity(item)} pieces`} · proposed: {suggestedVariationName(item.name || '', name) || '(name required)'}</span>
            </label>)}</div>
            <button type="button" disabled={!checked.some(id => matches.some(item => item.id === id))} onClick={() => addExisting(checked.filter(id => matches.some(item => item.id === id)))} className="rounded-lg bg-emerald-700 px-3 py-2 text-sm disabled:opacity-40">Add selected matches</button>
          </div>}
          <div className="flex flex-wrap gap-2">
            <select aria-label="Existing item to group" value={selected} onChange={event => setSelected(event.target.value)} className={`${input} min-w-0 flex-1`}><option value="">Select any existing item in this category...</option>{available.map(item => <option key={item.id} value={item.id}>{item.name} ({fabric ? `${item.stockMeters || 0} m` : `${variationQuantity(item)} pieces`})</option>)}</select>
            <button type="button" disabled={!selected} onClick={() => addExisting([selected])} className="rounded-lg bg-emerald-700 px-3 py-2 text-sm disabled:opacity-40">Add existing</button>
            <button type="button" onClick={() => setMembers(previous => [...previous, { id: createUuid(), colourName: '', price: '', isNew: true }])} className="rounded-lg bg-emerald-700 px-3 py-2 text-sm">Add new variation</button>
          </div>
          {members.map((member, index) => <div key={member.id} className="space-y-2 rounded-xl border border-emerald-700 p-3">
            {(member.imageUrl ?? fabrics.find(item => item.id === member.id)?.imageUrl) && <img src={member.imageUrl ?? fabrics.find(item => item.id === member.id)?.imageUrl} alt={`Variation ${index + 1} photo`} className="h-24 w-24 rounded-lg object-cover" />}
            <div className="flex flex-wrap gap-2">
              {(['Camera', 'Gallery'] as const).map(source => <label key={source} className="cursor-pointer rounded-lg border border-emerald-600 px-3 py-2 text-xs">
                {source}<input aria-label={`Variation ${index + 1} ${source.toLowerCase()}`} type="file" accept="image/*" {...(source === 'Camera' ? { capture: 'environment' as const } : {})} className="sr-only" onChange={async event => {
                  const file = event.target.files?.[0]
                  event.target.value = ''
                  if (!file) return
                  const memberId = member.id
                  setBusy(true); setError('')
                  try {
                    const photo = await compressImage(file)
                    if (!validVariationPhoto(photo)) throw new Error('This photo is too large; choose a smaller image')
                    changeById(memberId, { imageUrl: photo })
                  } catch (failure) { setError(failure instanceof Error ? failure.message : 'Could not load variation photo') }
                  finally { setBusy(false) }
                }} />
              </label>)}
              {(member.imageUrl ?? fabrics.find(item => item.id === member.id)?.imageUrl) && <button type="button" aria-label={`Remove variation ${index + 1} photo`} onClick={() => changeById(member.id, { imageUrl: '' })} className="text-xs text-red-200">Remove photo</button>}
            </div>
            <p className="text-xs text-emerald-200">{member.isNew ? 'New variation' : fabrics.find(item => item.id === member.id)?.name || 'Saved variation'}</p>
            <div className="flex flex-wrap items-end gap-2">
              <label className="min-w-0 flex-1 text-xs">Variation (colour / print / design)<input aria-label={`Variation ${index + 1} name`} value={member.colourName} onChange={event => change(index, { colourName: event.target.value })} maxLength={60} className={input} placeholder="Olive Green / Lotus Print" /></label>
              <label className="min-w-0 flex-1 text-xs">Override ₹ / {fabric ? 'metre' : 'piece or set'} (blank = default)<input aria-label={`Variation ${index + 1} price override`} value={member.price} type="number" min="0.01" step="0.01" onChange={event => change(index, { price: event.target.value })} className={input} /></label>
              {member.isNew && !fabric && <label className="min-w-0 flex-1 text-xs">Sizes (comma-separated; blank = one size)<input aria-label={`Variation ${index + 1} sizes`} value={member.sizes || ''} onChange={event => change(index, { sizes: event.target.value })} placeholder="M, L, XL" className={input} /></label>}
              <button type="button" onClick={() => { setMembers(previous => previous.filter(row => row.id !== member.id)); if (receiveId === member.id) setReceiveId('') }} className="min-h-10 rounded-lg border border-red-800 px-3 text-xs text-red-200">Remove from group</button>
            </div>
            {member.isNew && canManagePurchase && (() => {
              const sizes = fabric ? [] : (member.sizes || '').split(',').map(size => size.trim()).filter(Boolean)
              return sizes.length ? <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">{sizes.map(size => <label key={size} className="text-xs">Opening {size}
                <input aria-label={`Variation ${index + 1} opening ${size}`} type="number" min="0" max="500" step="1" value={member.openingSizes?.[size] || ''} onChange={event => change(index, { openingSizes: { ...member.openingSizes, [size]: event.target.value } })} className={input} />
              </label>)}</div> : <label className="block text-xs">Opening stock ({fabric ? 'metres' : 'pieces'})
                <input aria-label={`Variation ${index + 1} opening stock`} type="number" min="0" step={fabric ? '0.001' : '1'} value={member.opening || ''} onChange={event => change(index, { opening: event.target.value })} className={input} placeholder="Enter 0 if none" />
              </label>
            })()}
          </div>)}
          {onReceive && members.some(member => !member.isNew) && <label className="block text-xs">After saving<select aria-label="Receive stock after saving" value={receiveId} onChange={event => setReceiveId(event.target.value)} className={input}><option value="">No additional stock for existing variations</option>{members.filter(member => !member.isNew).map(member => <option key={member.id} value={member.id}>Receive stock: {member.colourName || 'Unnamed variation'}</option>)}</select></label>}
        </fieldset>
        {preview && <div className="space-y-2 rounded-xl border border-lime-500 p-3 text-sm">
          <h3 className="font-bold">Preview: {name}</h3>
          <p>{totals.colours} variations · {fabric ? `${totals.metres} m · ${totals.pieces} full 2.5-metre pieces` : `${totals.pieces} pieces / sets`}</p>
          {members.map(member => <div key={member.id} className="flex items-center gap-2">
            {(member.imageUrl ?? fabrics.find(item => item.id === member.id)?.imageUrl) && <img src={member.imageUrl ?? fabrics.find(item => item.id === member.id)?.imageUrl} alt={`${member.colourName} preview`} className="h-12 w-12 rounded object-cover" />}
            <p>{name.trim()} - {member.colourName.trim()} · ₹{(Number(member.price || price) * (fabric ? 2.5 : 1)).toLocaleString('en-IN', { maximumFractionDigits: 2 })} / {fabric ? '2.5 m' : 'piece or set'}{member.isNew && canManagePurchase ? ` · opening ${fabric ? `${member.opening} m` : (member.sizes || '').trim() ? (member.sizes || '').split(',').map(size => `${size.trim()}: ${member.openingSizes?.[size.trim()] || '0'}`).join(', ') : `${member.opening} pieces`}` : ''}</p>
          </div>)}
          <p className="text-xs text-emerald-200">Existing stock quantities, size breakdowns and historical bills will not change. Removed variations remain standalone stock with their saved price.</p>
        </div>}
        <div className="flex justify-end gap-2">
          {preview ? <><button type="button" disabled={busy} onClick={() => setPreview(false)} className="rounded-lg border border-emerald-700 px-3 py-2">Back</button><button type="button" disabled={busy} onClick={() => void save()} className="rounded-lg bg-lime-400 px-4 py-2 font-bold text-emerald-950">{busy ? 'Saving...' : receiveId ? 'Save and receive stock' : 'Save product group'}</button></>
            : <button type="button" disabled={busy || !ready} onClick={() => {
              setError('')
              try { validate(); setPreview(true) } catch (failure) { setError(failure instanceof Error ? failure.message : 'Check variation details') }
            }} className="rounded-lg bg-lime-400 px-4 py-2 font-bold text-emerald-950">Preview group</button>}
        </div>
      </>}
    </section>
  </div>
}
