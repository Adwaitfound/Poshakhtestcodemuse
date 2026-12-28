'use client'

import React, { useEffect, useRef, useState } from 'react'
import { createUuid } from '@/lib/create-uuid'

interface MergeCustomer {
  id: string
  name: string
  phone?: string
  profileRevision?: number | string
  updatedAt?: string | null
}

export default function CustomerMergeDialog({ customers, onClose, onMerged }: {
  customers: MergeCustomer[]
  onClose: () => void
  onMerged: () => Promise<void>
}) {
  const [search, setSearch] = useState('')
  const [targetId, setTargetId] = useState('')
  const [sourceId, setSourceId] = useState('')
  const [confirmed, setConfirmed] = useState(false)
  const [busy, setBusy] = useState(false)
  const [merged, setMerged] = useState(false)
  const [error, setError] = useState('')
  const retry = useRef<{ signature: string; requestId: string } | null>(null)
  const target = customers.find(customer => customer.id === targetId)
  const source = customers.find(customer => customer.id === sourceId)
  useEffect(() => { setConfirmed(false) }, [target?.id, target?.profileRevision, target?.updatedAt, source?.id, source?.profileRevision, source?.updatedAt])
  const term = search.trim().toLowerCase()
  const options = customers.filter(customer => !term || [customer.name, customer.phone, customer.id]
    .some(value => String(value || '').toLowerCase().includes(term))).slice(0, 100)
  const label = (customer: MergeCustomer) => `${customer.name} · ${customer.phone || 'No phone'} · ID ${customer.id}`
  async function merge() {
    if (!target || !source || !confirmed || busy) return
    setBusy(true); setError('')
    try {
      const targetRevision = Number(target.profileRevision ?? 0)
      const sourceRevision = Number(source.profileRevision ?? 0)
      if (!Number.isSafeInteger(targetRevision) || targetRevision < 0 || !Number.isSafeInteger(sourceRevision) || sourceRevision < 0) {
        throw new Error('Customer revision is invalid. Refresh the list before merging.')
      }
      const body = { action: 'merge', targetId, sourceId, targetRevision, sourceRevision,
        targetUpdatedAt: target.updatedAt ?? null, sourceUpdatedAt: source.updatedAt ?? null, confirmed: true }
      const signature = JSON.stringify(body)
      if (!retry.current || retry.current.signature !== signature) retry.current = { signature, requestId: createUuid() }
      const response = await fetch('/api/fc/customers', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...body, requestId: retry.current.requestId }),
      })
      const result = await response.json()
      if (!response.ok) throw new Error(result.error || 'Customers could not be merged')
      retry.current = null
      setMerged(true)
      try { await onMerged() }
      catch { throw new Error('Customers were merged, but the list could not refresh. Reload the page before continuing.') }
      onClose()
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'Customers could not be merged')
    } finally { setBusy(false) }
  }
  const field = 'min-h-11 w-full rounded-xl border border-emerald-700 bg-gray-950 p-3 text-sm text-white'
  return <div role="dialog" aria-modal="true" aria-label="Merge customers" className="fixed inset-0 z-50 flex items-center justify-center bg-black/90 p-3">
    <div className="max-h-full w-full max-w-xl space-y-4 overflow-y-auto rounded-2xl border border-emerald-800 bg-gray-900 p-4 text-white">
      <div className="flex items-start justify-between gap-3"><h2 className="text-lg font-bold">Merge customers</h2><button type="button" disabled={busy} onClick={onClose} className="min-h-11 px-3 text-lime-200">Close</button></div>
      <p className="text-sm text-amber-200">Only combine profiles after verifying they are the same person. Names or phone numbers alone are not proof.</p>
      <label className="block text-xs text-emerald-200">Find profiles<input className={`${field} mt-1`} value={search} onChange={event => setSearch(event.target.value)} placeholder="Search name, phone or customer ID" /></label>
      <p className="text-xs text-emerald-200">Showing up to 100 matches. Search to narrow the list.</p>
      <label className="block text-xs text-emerald-200">Profile to keep<select aria-label="Profile to keep" className={`${field} mt-1`} value={targetId} onChange={event => { setTargetId(event.target.value); setConfirmed(false) }}>
        <option value="">Choose customer to keep</option>{target && !options.some(option => option.id === target.id) && <option value={target.id}>{label(target)}</option>}{options.map(customer => <option key={customer.id} value={customer.id}>{label(customer)}</option>)}
      </select></label>
      <label className="block text-xs text-emerald-200">Duplicate to combine into it<select aria-label="Duplicate to combine" className={`${field} mt-1`} value={sourceId} onChange={event => { setSourceId(event.target.value); setConfirmed(false) }}>
        <option value="">Choose duplicate</option>{source && !options.some(option => option.id === source.id) && <option value={source.id}>{label(source)}</option>}{options.map(customer => <option key={customer.id} value={customer.id}>{label(customer)}</option>)}
      </select></label>
      {target && source && target.id !== source.id && <>
        <p className="text-sm text-emerald-100">Keep <strong>{label(target)}</strong>. Move the duplicate’s bills and measurement history to this profile. The kept profile’s contact details remain unchanged. The duplicate disappears from the customer list; the merge is recorded for recovery.</p>
        <label className="flex min-h-11 items-center gap-2 text-sm text-amber-200"><input type="checkbox" aria-label="I verified these are the same person" checked={confirmed} onChange={event => setConfirmed(event.target.checked)} />I verified these are the same person.</label>
      </>}
      {targetId && targetId === sourceId && <p role="alert" className="text-sm text-red-200">Choose two different customer profiles.</p>}
      {error && <p role="alert" className="text-sm text-red-200">{error}</p>}
      <button type="button" disabled={merged || busy || !confirmed || !target || !source || target.id === source.id} onClick={() => void merge()} className="min-h-11 w-full rounded-xl bg-lime-400 p-3 font-bold text-emerald-950 disabled:opacity-40">{busy ? 'Merging…' : merged ? 'Merged' : 'Merge verified customers'}</button>
    </div>
  </div>
}
