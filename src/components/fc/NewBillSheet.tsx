'use client'

import React, { useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Check, Scissors, Search, ShoppingBag, Sparkles, X } from 'lucide-react'
import type { CheckoutCustomer } from '@/lib/unified-checkout'

export type NewBillKind = 'product' | 'tailoring' | 'consolidated'

const KINDS: { kind: NewBillKind; title: string; detail: string; icon: typeof ShoppingBag }[] = [
  { kind: 'product', title: 'Product bill', detail: 'Fabric, readymades and stock items', icon: ShoppingBag },
  { kind: 'tailoring', title: 'Tailoring', detail: 'Garments, measurements and delivery date', icon: Scissors },
  { kind: 'consolidated', title: 'Product + Tailoring', detail: 'Consolidated — product first, then tailoring for the same customer, printed together', icon: Sparkles },
]

export default function NewBillSheet({ customers, storeId, onClose, onStart }: {
  customers: CheckoutCustomer[]
  storeId: string
  onClose: () => void
  onStart: (kind: NewBillKind, customer?: CheckoutCustomer) => void
}) {
  const [kind, setKind] = useState<NewBillKind>('consolidated')
  const [query, setQuery] = useState('')
  const [customer, setCustomer] = useState<CheckoutCustomer | undefined>()
  const touchY = useRef<number | null>(null)

  useEffect(() => {
    const previousOverflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    return () => { document.body.style.overflow = previousOverflow }
  }, [])

  const matches = useMemo(() => {
    const search = query.trim().toLowerCase()
    if (!search || customer) return []
    return customers
      .filter(entry => [entry.name, entry.phone].some(value => String(value || '').toLowerCase().includes(search)))
      .slice(0, 6)
  }, [customers, query, customer])

  // Portal to body: page sections use a rise-in transform animation, which
  // would otherwise trap this fixed sheet inside the tall page (dim overlay
  // visible, sheet itself below the viewport).
  return createPortal(<div role="dialog" aria-modal="true" aria-label="New bill" className="d-bill-sheet-backdrop" onClick={onClose}>
    <div className="d-bill-sheet" onClick={event => event.stopPropagation()}
      onTouchStart={event => { touchY.current = event.touches[0].clientY }}
      onTouchEnd={event => {
        if (touchY.current !== null && event.changedTouches[0].clientY - touchY.current > 90) onClose()
        touchY.current = null
      }}>
      <div className="d-sheet-handle" aria-hidden="true" />
      <header className="d-bill-sheet-head">
        <div>
          <p>{storeId === 'fc' ? 'FC Road' : storeId === 'br' ? 'Baner' : storeId.toUpperCase()} · Offline store</p>
          <h2>New bill</h2>
        </div>
        <button type="button" aria-label="Close new bill" onClick={onClose}><X size={18} aria-hidden="true" /></button>
      </header>

      <section aria-label="Existing customer" className="d-bill-sheet-section">
        <h3>Who is this for?</h3>
        {customer ? <div className="d-bill-customer-selected">
          <span><strong>{customer.name}</strong>{customer.phone ? <small>{customer.phone}</small> : null}</span>
          <button type="button" onClick={() => { setCustomer(undefined); setQuery('') }}>Change</button>
        </div> : <>
          <label className="d-bill-search">
            <Search size={18} aria-hidden="true" />
            <input aria-label="Search existing customer" value={query} onChange={event => setQuery(event.target.value)} placeholder="Search existing customer by name or phone" />
          </label>
          {matches.length > 0 && <div className="d-bill-customer-list">
            {matches.map(entry => <button key={entry.id || `${entry.name}-${entry.phone}`} type="button" onClick={() => setCustomer(entry)}>
              <span><strong>{entry.name}</strong>{entry.phone ? <small>{entry.phone}</small> : null}</span>
              <Check size={16} aria-hidden="true" />
            </button>)}
          </div>}
          {query.trim() && !matches.length && <p className="d-bill-sheet-note">No existing customer matches. Continue and add them as a new customer in the next step.</p>}
          {!query.trim() && <p className="d-bill-sheet-note">Pick an existing customer, or continue to add a new one.</p>}
        </>}
      </section>

      <section aria-label="Bill type" className="d-bill-sheet-section">
        <h3>What are we billing?</h3>
        <div className="d-bill-kind-list">
          {KINDS.map(({ kind: value, title, detail, icon: Icon }) => <button key={value} type="button" aria-pressed={kind === value}
            className={kind === value ? 'd-bill-kind d-bill-kind-on' : 'd-bill-kind'} onClick={() => setKind(value)}>
            <span className="d-bill-kind-icon"><Icon size={20} aria-hidden="true" /></span>
            <span className="d-bill-kind-text"><strong>{title}</strong><small>{detail}</small></span>
            {kind === value && <Check size={18} aria-hidden="true" />}
          </button>)}
        </div>
      </section>

      <button type="button" className="d-bill-sheet-cta" onClick={() => onStart(kind, customer)}>
        {kind === 'consolidated' ? 'Start consolidated bill' : kind === 'tailoring' ? 'Start tailoring bill' : 'Start product bill'}
        {customer ? ` · ${customer.name}` : ''}
      </button>
      <p className="d-bill-sheet-note d-bill-sheet-foot">Swipe down to close. Nothing is saved until you complete payment.</p>
    </div>
  </div>, document.body)
}
