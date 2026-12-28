'use client'

import React, { useEffect, useState } from 'react'
import { productCategoryOptions, PROTECTED_PRODUCT_CATEGORIES } from '@/lib/product-categories'
import { notifyProductTypesChanged, subscribeProductTypeChanges } from '@/lib/product-type-sync'

export function useProductCategories() {
  const [names, setNames] = useState<string[]>([])
  const [error, setError] = useState('')
  async function reload() {
    setError('')
    try {
      const response = await fetch('/api/inventory/product-types', { credentials: 'include', cache: 'no-store' })
      const result = await response.json()
      if (!response.ok) throw new Error(result.error || 'Could not load product types')
      if (!Array.isArray(result.types) || result.types.some((type: { name?: unknown }) => typeof type?.name !== 'string')) throw new Error('Invalid product type response')
      setNames(result.types.map((type: { name: string }) => type.name))
    } catch (failure) { setError((failure as Error).message) }
  }
  useEffect(() => {
    let active = true
    let pending = false
    async function refresh() {
      if (!active || pending || document.visibilityState !== 'visible') return
      pending = true
      await reload()
      pending = false
    }
    void refresh()
    const unsubscribe = subscribeProductTypeChanges(() => void refresh())
    const timer = window.setInterval(() => void refresh(), 300000)
    window.addEventListener('focus', refresh)
    document.addEventListener('visibilitychange', refresh)
    return () => {
      active = false
      unsubscribe()
      window.clearInterval(timer)
      window.removeEventListener('focus', refresh)
      document.removeEventListener('visibilitychange', refresh)
    }
  }, [])
  return { names, error, reload }
}

interface Props {
  value: string
  onChange: (value: string) => void
  canCreate?: boolean
  options?: string[]
  disabled?: boolean
  label?: string
  className?: string
  pieceOnly?: boolean
}

export default function ProductCategorySelect({ value, onChange, canCreate = false, options = [], disabled = false, label = 'Product type', className = '', pieceOnly = false }: Props) {
  const registry = useProductCategories()
  const [adding, setAdding] = useState(false)
  const [name, setName] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [managing, setManaging] = useState(false)
  const [removing, setRemoving] = useState('')
  const [replacement, setReplacement] = useState('')
  const [confirmRemoval, setConfirmRemoval] = useState(false)
  const [message, setMessage] = useState('')
  const choices = productCategoryOptions(options, registry.names)
  async function remove() {
    setError(''); setMessage(''); setBusy(true)
    try {
      const response = await fetch('/api/inventory/product-types', {
        method: 'DELETE', credentials: 'include', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: removing, replacement: replacement || null }),
      })
      const result = await response.json()
      if (!response.ok) throw new Error(result.error || 'Could not remove product type')
      if (result.removed !== removing) throw new Error('Product type removal was not confirmed')
      await registry.reload()
      notifyProductTypesChanged()
      if (value === removing) onChange(result.replacement || 'Outfit')
      setMessage(result.replacement ? `${removing} merged into ${result.replacement} across Online, BR and FC.` : `${removing} removed.`)
      setRemoving(''); setReplacement(''); setConfirmRemoval(false)
    } catch (failure) { setError((failure as Error).message); setConfirmRemoval(false) }
    finally { setBusy(false) }
  }
  async function create() {
    setError('')
    if (!name.trim() || name.trim().length > 60) { setError('Enter a product type name of 1 to 60 characters'); return }
    setBusy(true)
    try {
      const response = await fetch('/api/inventory/product-types', { method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: name.trim() }) })
      const result = await response.json()
      if (!response.ok) throw new Error(result.error || 'Could not add product type')
      if (typeof result.type?.name !== 'string') throw new Error('Product type was not confirmed')
      await registry.reload()
      notifyProductTypesChanged()
      onChange(result.type.name); setAdding(false); setName('')
    } catch (failure) { setError((failure as Error).message) }
    finally { setBusy(false) }
  }
  return <div className="min-w-0 space-y-2">
    <label className="block text-xs text-lime-200">{label}<select aria-label={label} value={value} disabled={disabled || busy} onChange={event => onChange(event.target.value)} className={className || 'mt-1 min-h-12 w-full rounded-xl border border-emerald-700 bg-gray-900 px-3 text-base text-white'}>
      {!choices.includes(value) && <option value={value} disabled>{value} (no longer available)</option>}
      {choices.filter(category => !pieceOnly || category !== 'Fabric').map(category => <option key={category}>{category}</option>)}
    </select></label>
    {canCreate && !disabled && <button type="button" disabled={busy} onClick={() => { setAdding(previous => !previous); setError('') }} className="min-h-10 text-xs font-bold text-lime-300">{adding ? 'Cancel new type' : '+ Add new product type'}</button>}
    {canCreate && !disabled && <button type="button" disabled={busy} onClick={() => { setManaging(previous => !previous); setError(''); setMessage(''); setConfirmRemoval(false) }} className="ml-4 min-h-10 text-xs font-bold text-lime-300">Manage product types</button>}
    {adding && <div className="space-y-2 rounded-xl border border-emerald-700 p-3"><input aria-label="New product type name" maxLength={60} value={name} disabled={busy} onChange={event => setName(event.target.value)} placeholder="e.g. Trousers" className="min-h-12 w-full rounded-lg bg-gray-950 p-3 text-base text-white" /><p className="text-xs text-emerald-200">Available in Online, BR and FC. New types are sold as pieces.</p><button type="button" disabled={busy} onClick={() => void create()} className="min-h-11 rounded-lg bg-lime-400 px-4 text-sm font-bold text-emerald-950">{busy ? 'Adding...' : 'Save product type'}</button></div>}
    {managing && <div className="space-y-3 rounded-xl border border-emerald-700 p-3">
      <label className="block text-xs text-lime-200">Type to remove<select aria-label="Type to remove" value={removing} disabled={busy} onChange={event => { setRemoving(event.target.value); setReplacement(''); setConfirmRemoval(false); setError(''); setMessage('') }} className="mt-1 min-h-12 w-full rounded-lg bg-gray-950 p-3 text-base text-white">
        <option value="">Choose a type</option>
        {registry.names.filter(type => !PROTECTED_PRODUCT_CATEGORIES.includes(type)).map(type => <option key={type}>{type}</option>)}
      </select></label>
      <label className="block text-xs text-lime-200">Replace with<select aria-label="Replace product type with" value={replacement} disabled={busy} onChange={event => { setReplacement(event.target.value); setConfirmRemoval(false) }} className="mt-1 min-h-12 w-full rounded-lg bg-gray-950 p-3 text-base text-white">
        <option value="">Remove only if unused</option>
        {registry.names.filter(type => type !== removing && type !== 'Fabric').map(type => <option key={type}>{type}</option>)}
      </select></label>
      <p className="text-xs text-emerald-200">Used types need a replacement. Merging updates current Online, BR and FC products and colour groups together. Stock, sizes, images, barcodes and past bills stay unchanged. Core stock types cannot be removed.</p>
      {confirmRemoval && <p role="status" className="text-xs font-bold text-amber-300">{replacement ? `Merge all ${removing} products into ${replacement} and remove ${removing}? This cannot be undone automatically.` : `Remove ${removing}? It will be refused if any products still use it.`}</p>}
      <button type="button" disabled={busy || !removing} onClick={() => { if (confirmRemoval) void remove(); else setConfirmRemoval(true) }} className="min-h-11 rounded-lg bg-red-700 px-4 text-sm font-bold text-white disabled:opacity-50">{busy ? 'Removing...' : confirmRemoval ? 'Confirm remove product type' : 'Review removal'}</button>
      {message && <p role="status" className="text-xs text-lime-200">{message}</p>}
    </div>}
    {(error || registry.error) && <p role="alert" className="text-xs text-red-300">{error || registry.error}</p>}
  </div>
}
