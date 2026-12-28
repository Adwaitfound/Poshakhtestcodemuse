'use client'

import React, { useEffect, useId, useRef, useState } from 'react'
import type { CheckoutCustomer } from '@/lib/unified-checkout'
import { createUuid } from '@/lib/create-uuid'
import CheckoutHelp from './CheckoutHelp'

interface Props {
  customers: CheckoutCustomer[]
  name: string
  phone: string
  address: string
  customerId: string
  onChange: (customer: { name: string; phone: string; address: string; id: string }) => void
  onProfileEditingChange?: (editing: boolean) => void
  compact?: boolean
}
const input = 'min-h-11 w-full min-w-0 rounded-lg border border-emerald-700 bg-emerald-950 px-3 py-2 text-base text-white sm:text-sm'

export default function CheckoutCustomerFields({ customers, name, phone, address, customerId, onChange, onProfileEditingChange, compact = false }: Props) {
  const [open, setOpen] = useState(false)
  const [active, setActive] = useState(-1)
  const [editing, setEditing] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [duplicatePhone, setDuplicatePhone] = useState(false)
  const [acknowledgeDuplicatePhone, setAcknowledgeDuplicatePhone] = useState(false)
  const retry = useRef<{ signature: string; requestId: string } | null>(null)
  const revision = useRef<string | number | undefined>()
  const listId = useId()
  const containerRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!open) return
    const dismissOutside = (event: PointerEvent) => {
      if (event.target instanceof Node && !containerRef.current?.contains(event.target)) {
        setOpen(false); setActive(-1)
      }
    }
    document.addEventListener('pointerdown', dismissOutside)
    return () => document.removeEventListener('pointerdown', dismissOutside)
  }, [open])
  useEffect(() => { onProfileEditingChange?.(editing) }, [editing, onProfileEditingChange])
  useEffect(() => { revision.current = undefined; retry.current = null; setDuplicatePhone(false); setAcknowledgeDuplicatePhone(false) }, [customerId])
  const term = name.trim().toLowerCase()
  const matches = customers.filter(customer => !term || customer.name.toLowerCase().includes(term) || customer.phone?.includes(term)).slice(0, 8)
  function choose(customer: CheckoutCustomer) {
    revision.current = undefined; retry.current = null
    setDuplicatePhone(false); setAcknowledgeDuplicatePhone(false)
    onChange({ name: customer.name, phone: customer.phone || '', address: customer.address || '', id: customer.id })
    setOpen(false); setActive(-1); setEditing(false); setError('')
  }
  async function saveProfile() {
    setSaving(true); setError('')
    try {
      const selected = customers.find(customer => customer.id === customerId)
      const body = { action: 'update', customerId, updates: { name, phone, address }, acknowledgeDuplicatePhone,
        expectedRevision: revision.current ?? selected?.customerRevision ?? selected?.revision ?? selected?.updatedAt }
      const signature = JSON.stringify(body)
      if (!retry.current || retry.current.signature !== signature) retry.current = { signature, requestId: createUuid() }
      const response = await fetch('/api/fc/customers', { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...body, requestId: retry.current.requestId }) })
      const result = await response.json()
      if (!response.ok) {
        if (result.code === 'duplicate_phone') setDuplicatePhone(true)
        throw new Error(result.error || 'Could not update customer details')
      }
      revision.current = result.customer.customerRevision ?? result.customer.revision ?? result.customer.updatedAt
      retry.current = null; setDuplicatePhone(false); setAcknowledgeDuplicatePhone(false)
      onChange({ id: customerId, name: result.customer.name, phone: result.customer.phone || '', address: result.customer.address || '' })
      setEditing(false)
    } catch (failure) { setError(failure instanceof Error ? failure.message : 'Could not update customer') }
    finally { setSaving(false) }
  }
  return <section className="checkout-customer-fields grid gap-3 sm:grid-cols-2">
    <div ref={containerRef} className="relative" onBlur={event => {
      // Mobile Safari may blur to no element before dispatching a suggestion's click.
      if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) {
        setOpen(false); setActive(-1)
      }
    }}>
      <label className="block text-xs">Customer name
        <input aria-label="Billing customer name" role="combobox" aria-autocomplete="list" aria-expanded={open && matches.length > 0} aria-controls={listId}
          aria-activedescendant={open && active >= 0 ? `${listId}-${active}` : undefined}
          className={input} value={name} maxLength={120} readOnly={!!customerId && !editing} disabled={saving} autoComplete="off" placeholder="Name or search existing customer..."
          onFocus={() => { if (!customerId) setOpen(true) }} onChange={event => { onChange({ name: event.target.value, phone, address, id: customerId }); setOpen(!customerId); setActive(-1) }}
          onKeyDown={event => {
            if (event.key === 'Escape') { setOpen(false); setActive(-1) }
            if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
              event.preventDefault(); setOpen(true)
              setActive(previous => !matches.length ? -1 : previous < 0 ? (event.key === 'ArrowDown' ? 0 : matches.length - 1) : (previous + (event.key === 'ArrowDown' ? 1 : -1) + matches.length) % matches.length)
            }
            if (event.key === 'Enter' && open && active >= 0 && matches[active]) { event.preventDefault(); choose(matches[active]) }
          }} />
      </label>
      {open && matches.length > 0 && <div id={listId} role="listbox" aria-label="Customer suggestions" className="absolute left-0 right-0 top-full z-20 mt-1 max-h-64 overflow-y-auto rounded-xl border border-emerald-700 bg-gray-800 shadow-xl">
        {matches.map((customer, index) => <button key={customer.id} id={`${listId}-${index}`} role="option" aria-selected={active === index} type="button"
          className={`flex min-h-11 w-full items-center justify-between gap-2 px-3 py-2 text-left text-sm text-white hover:bg-emerald-900 ${active === index ? 'bg-emerald-900' : ''}`}
          onClick={() => choose(customer)}><span>{customer.name}</span><span className="text-xs text-lime-200">{customer.phone}</span></button>)}
      </div>}
      {open && term && matches.length === 0 && <p className="mt-1 text-xs text-emerald-200">New customer — continue with this name and phone.</p>}
    </div>
    <label className="text-xs">Phone<input aria-label="Billing phone" type="tel" className={input} value={phone} maxLength={30} readOnly={!!customerId && !editing} disabled={saving} onChange={event => onChange({ name, phone: event.target.value, address, id: customerId })} /></label>
    <label className="text-xs sm:col-span-2">Address (optional)<textarea aria-label="Billing customer address" autoComplete="street-address" className={input} rows={2} value={address} maxLength={1000} placeholder="Street, area, city and PIN code" onChange={event => onChange({ name, phone, address: event.target.value, id: customerId })} /></label>
    {customerId && <div className="space-y-2 sm:col-span-2">
      {compact ? <div className="flex items-center justify-between text-xs text-emerald-200"><span>Linked · {customerId.slice(-8)}</span><CheckoutHelp label="Linked customer">Same names may belong to different people; verify the phone. Edit the selected profile or choose another customer. Linked orders and reprinted bills show the current customer name; financial records remain unchanged.</CheckoutHelp></div> : <p className="text-xs text-emerald-200">Linked customer · {customerId.slice(-8)}. Same names may belong to different people; verify the phone.</p>}
      <div className="flex flex-wrap gap-2">
        <button type="button" disabled={saving} className="min-h-11 rounded-lg border border-emerald-700 px-3 text-xs text-lime-200" onClick={() => editing ? void saveProfile() : setEditing(true)}>{saving ? 'Saving...' : editing ? 'Save customer details' : 'Edit selected customer'}</button>
        <button type="button" disabled={saving} className="min-h-11 rounded-lg border border-emerald-700 px-3 text-xs text-lime-200" onClick={() => { onChange({ name: '', phone: '', address: '', id: '' }); setEditing(false); setOpen(true); setError('') }}>Choose / create another customer</button>
      </div>
      {editing && <p className="text-xs text-amber-200">Save these profile changes before billing. Linked orders and reprinted bills show the current customer name. Previous bill amounts, phone and address remain unchanged.</p>}
      {editing && duplicatePhone && <label className="flex min-h-11 items-center gap-2 text-xs text-amber-200"><input type="checkbox" checked={acknowledgeDuplicatePhone} onChange={event => setAcknowledgeDuplicatePhone(event.target.checked)} />Verified separate customers sharing a phone. Keep both; do not merge.</label>}
      {error && <p role="alert" className="text-xs text-red-200">{error}</p>}
    </div>}
  </section>
}
