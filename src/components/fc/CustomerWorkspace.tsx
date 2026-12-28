'use client'

import React, { useEffect, useRef, useState } from 'react'
import { createUuid } from '@/lib/create-uuid'
import { compressImage } from '@/lib/utils'
import { STITCHING_MEASUREMENTS, getStitchingMeasurementFields, stitchingMeasurementLabel } from '@/lib/garment-measurements'
import { linkedCustomerOrders, orderMeasurementHistory, customerPending, isTailoringOrder, tailoringStage, type BillKind, type CustomerOrder, type CustomerProfile, type MeasurementRecord } from '@/lib/customer-tailoring'
import { orderReceipt } from '@/lib/offline-bill'
import ReadymadeBill from './ReadymadeBill'
import TailoringJobProgress from './TailoringJobProgress'

const field = 'min-h-11 w-full min-w-0 rounded-xl border border-emerald-700 bg-gray-950 p-3 text-base text-white'
const button = 'min-h-11 rounded-xl border border-emerald-700 px-3 py-2 text-sm font-bold text-lime-200 disabled:opacity-40'
const money = (value: number) => `₹${value.toLocaleString('en-IN', { maximumFractionDigits: 2 })}`
type Tab = 'Profile' | 'Bills' | 'Tailoring requests' | 'Measurements'

export default function CustomerWorkspace({ customer: initial, orders: initialOrders, unlinkedOrders = [], canEdit = false, canLink = false, onClose, onRefresh, onStartBill, onOpenOrder }: {
  customer: CustomerProfile; orders: CustomerOrder[]; unlinkedOrders?: CustomerOrder[]; canEdit?: boolean; canLink?: boolean
  onClose: () => void; onRefresh?: () => Promise<void>
  onStartBill?: (kind: BillKind, customer: CustomerProfile, relatedOrder?: CustomerOrder) => void
  onOpenOrder?: (order: CustomerOrder) => void
}) {
  const [customer, setCustomer] = useState(initial)
  const [orders, setOrders] = useState(linkedCustomerOrders(initialOrders, initial.id))
  const [history, setHistory] = useState<MeasurementRecord[]>([])
  const [tab, setTab] = useState<Tab>('Profile')
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [name, setName] = useState(initial.name)
  const [phone, setPhone] = useState(initial.phone || '')
  const [address, setAddress] = useState(initial.address || '')
  const [birthday, setBirthday] = useState(initial.birthday || '')
  const [duplicatePhone, setDuplicatePhone] = useState(false)
  const [acknowledgeDuplicatePhone, setAcknowledgeDuplicatePhone] = useState(false)
  const [bill, setBill] = useState<CustomerOrder | null>(null)
  const [editingMeasurements, setEditingMeasurements] = useState(false)
  const [garmentType, setGarmentType] = useState('Kurta')
  const [unit, setUnit] = useState<'in' | 'cm'>('in')
  const [measurements, setMeasurements] = useState<Record<string, string>>({})
  const [measurementPhotos, setMeasurementPhotos] = useState<string[]>([])
  const [confirmed, setConfirmed] = useState(false)
  const [linkId, setLinkId] = useState('')
  const [linkReason, setLinkReason] = useState('')
  const [receivedAmount, setReceivedAmount] = useState('')
  const [paymentMode, setPaymentMode] = useState('Cash')
  const [allocations, setAllocations] = useState<Record<string, string>>({})
  const retry = useRef<{ signature: string; requestId: string } | null>(null)
  const mounted = useRef(true)
  const profileDirty = useRef(false)

  async function load() {
    setLoading(true); setError('')
    try {
      const response = await fetch(`/api/fc/customers?customerId=${encodeURIComponent(initial.id)}`, { cache: 'no-store' })
      const result = await response.json()
      if (!response.ok) throw new Error(result.error || 'Could not load full customer history')
      if (mounted.current) {
        setCustomer(result.customer); setOrders(linkedCustomerOrders(result.orders || [], initial.id)); setHistory(result.measurementHistory || [])
        if (!profileDirty.current) {
          setName(result.customer.name); setPhone(result.customer.phone || '')
          setAddress(result.customer.address || ''); setBirthday(result.customer.birthday || '')
        }
      }
    } catch (failure) { if (mounted.current) setError(failure instanceof Error ? failure.message : 'Could not load customer details') }
    finally { if (mounted.current) setLoading(false) }
  }
  useEffect(() => { mounted.current = true; void load(); return () => { mounted.current = false } }, [initial.id])
  async function save(action: string, payload: Record<string, unknown>) {
    if (busy) return false
    setBusy(true); setError(''); setNotice('')
    try {
      const body = { action, customerId: customer.id, expectedRevision: customer.customerRevision ?? customer.revision ?? customer.updatedAt, ...payload }
      const signature = JSON.stringify(body)
      if (!retry.current || retry.current.signature !== signature) retry.current = { signature, requestId: createUuid() }
      const response = await fetch('/api/fc/customers', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...body, requestId: retry.current.requestId }) })
      const result = await response.json()
      if (!response.ok) {
        if (response.status === 409 && /phone/i.test(result.error || '')) setDuplicatePhone(true)
        throw new Error(result.error || 'Customer changes were not saved')
      }
      if (result.customer && action !== 'link') setCustomer(result.customer)
      if (action === 'update' && payload.updates && typeof payload.updates === 'object' && 'name' in payload.updates) profileDirty.current = false
      retry.current = null; setDuplicatePhone(false); setAcknowledgeDuplicatePhone(false)
      setNotice('Saved. Existing issued bills and sent-job measurements are unchanged.')
      await load()
      if (onRefresh) {
        try { await onRefresh() }
        catch (failure) { setError(`Changes saved, but the store refresh failed: ${failure instanceof Error ? failure.message : 'Reload customer history.'}`) }
      }
      return true
    } catch (failure) { setError(failure instanceof Error ? failure.message : 'Could not save customer'); return false }
    finally { setBusy(false) }
  }
  const genericProfile: MeasurementRecord[] = Object.values(customer.measurements || {}).some(value => String(value).trim())
    ? [{ garmentType: 'General saved measurements', measurements: customer.measurements || {}, measurementUnit: customer.measurementUnit || 'in' }] : []
  const profiles: MeasurementRecord[] = Object.values(customer.measurementProfilesByGarment || {})
  const records = [...history, ...orderMeasurementHistory(orders), ...profiles, ...genericProfile].filter((record, index, values) =>
    values.findIndex(other => record.orderId && record.jobId ? other.orderId === record.orderId && other.jobId === record.jobId
      && JSON.stringify([other.measurements, other.measurementUnit, other.measurementPhotos]) === JSON.stringify([record.measurements, record.measurementUnit, record.measurementPhotos])
      : other.garmentType === record.garmentType && other.confirmedAt === record.confirmedAt
        && JSON.stringify([other.measurements, other.measurementUnit, other.measurementPhotos]) === JSON.stringify([record.measurements, record.measurementUnit, record.measurementPhotos])) === index)
  const requests = orders.filter(isTailoringOrder)
  const totalPending = orders.reduce((sum, order) => sum + customerPending(order), 0)
  const fields = Array.from(new Set([...getStitchingMeasurementFields(garmentType), ...Object.keys(measurements)]))
  const allocated = Object.values(allocations).reduce((sum, value) => sum + Math.round(Number(value || 0) * 100), 0) / 100
  function editMeasurements(record?: MeasurementRecord) {
    setGarmentType(record?.garmentType || 'Kurta'); setUnit(record?.measurementUnit || 'in')
    setMeasurements({ ...(record?.measurements || {}) }); setMeasurementPhotos([...(record?.measurementPhotos || [])])
    setConfirmed(false); setEditingMeasurements(true)
  }
  return <div role="dialog" aria-modal="true" aria-label="Customer details" className="fixed inset-0 z-50 flex justify-center bg-black/90 sm:p-4">
    <div className="flex h-[100dvh] w-full max-w-3xl flex-col overflow-hidden border border-emerald-800 bg-gray-900 text-white sm:h-[calc(100dvh-2rem)] sm:rounded-2xl">
      <header className="flex shrink-0 justify-between gap-3 border-b border-emerald-800 p-4"><div className="min-w-0"><h2 className="break-words text-lg font-bold">{customer.name}</h2><p className="text-xs text-emerald-200">{customer.phone || 'No phone'} · Customer {customer.id.slice(-8)}</p><p className="mt-1 text-xs text-lime-200">{orders.length} bills · {requests.length} tailoring requests · {money(totalPending)} pending</p></div><button type="button" className={button} disabled={busy} onClick={onClose}>Close</button></header>
      <nav aria-label="Customer sections" className="grid shrink-0 grid-cols-2 gap-2 border-b border-emerald-800 p-2 sm:grid-cols-4">{(['Profile', 'Bills', 'Tailoring requests', 'Measurements'] as const).map(value => <button type="button" key={value} aria-pressed={tab === value} className={`${button} ${tab === value ? 'bg-emerald-800' : ''}`} onClick={() => setTab(value)}>{value}</button>)}</nav>
      <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-3 sm:p-4">
        {loading && <p role="status" className="text-xs text-emerald-200">Loading full orders and measurements...</p>}
        {error && <div role="alert" className="space-y-2 rounded-xl bg-red-950 p-3 text-sm text-red-200"><p>{error}</p><button type="button" className={button} onClick={() => void load()}>Reload customer history</button></div>}
        {notice && <p role="status" className="rounded-xl bg-emerald-950 p-3 text-xs text-lime-200">{notice}</p>}
        {onStartBill && <div className="grid grid-cols-2 gap-2"><button type="button" className={`${button} bg-emerald-900`} disabled={loading || busy} onClick={() => onStartBill('product', customer)}>New product bill</button><button type="button" className={`${button} border-violet-700 bg-violet-950`} disabled={loading || busy} onClick={() => onStartBill('tailoring', customer)}>New tailoring request</button></div>}
        {tab === 'Profile' && <section className="space-y-3 rounded-2xl border border-emerald-800 p-4">
          <h3 className="font-bold">Customer profile</h3><p className="text-xs text-emerald-200">Names need not be unique. Customer ID keeps bills, measurements and requests linked when contact details change.</p>
          <fieldset disabled={busy || loading || !canEdit} className="space-y-3" onChange={() => { profileDirty.current = true }}>
            <label className="block text-xs">Name<input aria-label="Customer profile name" className={field} value={name} maxLength={120} onChange={event => setName(event.target.value)} /></label>
            <label className="block text-xs">Phone<input aria-label="Customer profile phone" className={field} value={phone} type="tel" maxLength={30} onChange={event => { setPhone(event.target.value); setDuplicatePhone(false); setAcknowledgeDuplicatePhone(false) }} /></label>
            <label className="block text-xs">Address<textarea aria-label="Customer profile address" className={field} value={address} maxLength={1000} onChange={event => setAddress(event.target.value)} /></label>
            <label className="block text-xs">Birthday<input aria-label="Customer birthday" className={field} type="date" value={birthday} onChange={event => setBirthday(event.target.value)} /></label>
            {duplicatePhone && <label className="flex min-h-11 items-center gap-2 text-xs text-amber-200"><input type="checkbox" checked={acknowledgeDuplicatePhone} onChange={event => setAcknowledgeDuplicatePhone(event.target.checked)} />This is a separate customer sharing this phone. Keep both profiles; do not merge.</label>}
            <button type="button" className={`${button} w-full bg-emerald-800`} onClick={() => void save('update', { updates: { name: name.trim(), phone: phone.trim(), address: address.trim(), birthday }, acknowledgeDuplicatePhone })}>{busy ? 'Saving...' : 'Save customer details'}</button>
            <div className="flex flex-wrap gap-2"><button type="button" className={button} onClick={() => void save('update', { updates: { isVIP: !customer.isVIP } })}>{customer.isVIP ? 'Remove VIP' : 'Mark VIP'}</button>{['fc','br'].map(store => <button key={store} type="button" className={button} aria-pressed={customer.createdFromStore === store} onClick={() => void save('update', { updates: { createdFromStore: store } })}>Original branch: {store.toUpperCase()}</button>)}</div>
          </fieldset>
        </section>}
        {tab === 'Bills' && <section className="space-y-3">
          {!!orders.some(order => order.unifiedCheckout && customerPending(order) > 0) && <details className="space-y-3 rounded-2xl border border-lime-800 p-3"><summary className="min-h-11 cursor-pointer font-bold text-lime-200">Receive payment · allocate to separate bills</summary>
            <fieldset disabled={busy || loading} className="space-y-3">
              <p className="text-xs text-emerald-200">Record the amount received once. Choose how much belongs to each bill; allocations must match exactly.</p>
              <label className="block text-xs">Total received<input aria-label="Customer total received" className={field} type="number" min="0.01" step="0.01" value={receivedAmount} onChange={event => setReceivedAmount(event.target.value)} /></label>
              <select aria-label="Customer payment mode" className={field} value={paymentMode} onChange={event => setPaymentMode(event.target.value)}>{['Cash','UPI','Card','Bank Transfer'].map(mode => <option key={mode}>{mode}</option>)}</select>
              {orders.filter(order => order.unifiedCheckout && customerPending(order) > 0).map(order => <label key={order.id} className="block text-xs">{order.orderNumber} · {money(customerPending(order))} pending<input aria-label={`Payment allocation ${order.orderNumber}`} className={field} type="number" min="0" max={customerPending(order)} step="0.01" value={allocations[order.id] || ''} onChange={event => setAllocations(previous => ({ ...previous, [order.id]: event.target.value }))} /></label>)}
              <p className="text-xs text-lime-200">Allocated {money(allocated)} of {money(Number(receivedAmount || 0))}</p>
              <button type="button" className={`${button} w-full`} onClick={async () => {
                const amount = Number(receivedAmount)
                const entries = orders.filter(order => Number(allocations[order.id]) > 0).map(order => ({ orderId: order.id, amount: Number(allocations[order.id]), expectedRevision: order.checkoutRevision }))
                if (!Number.isFinite(amount) || amount <= 0 || Object.values(allocations).some(value => !Number.isFinite(Number(value)) || Number(value) < 0) || Math.round(amount * 100) !== Math.round(allocated * 100) || !entries.length) { setError('Enter a positive received amount and allocate that exact amount between bills.'); return }
                if (entries.some(entry => !Number.isFinite(entry.amount) || entry.amount > customerPending(orders.find(order => order.id === entry.orderId)!))) { setError('An allocation exceeds its bill balance.'); return }
                if (await save('payment', { amount, paymentMode, allocations: entries })) { setReceivedAmount(''); setAllocations({}) }
              }}>Record allocated payment</button>
            </fieldset>
          </details>}
          {!orders.length && <p className="text-sm text-emerald-200">No bills linked to this customer ID yet.</p>}
          {orders.map(order => <article key={order.id} className="space-y-2 rounded-2xl border border-emerald-800 p-4">
            <div className="flex flex-wrap justify-between gap-2"><h3 className="font-bold">{order.orderNumber}</h3><span className="text-xs text-emerald-200">{order.billKind || (isTailoringOrder(order) ? 'Historical tailoring / combined' : 'Product')} bill</span></div>
            <p className="text-xs text-emerald-200">{order.orderDate || order.createdAt} · {order.status}</p>
            <p className="text-sm">Total {money(Number(order.totalBill ?? order.totalAmount ?? 0))} · Paid {money(Number(order.advancePaid ?? order.paidAmount ?? 0))} · Pending {money(customerPending(order))}</p>
            {order.purchaseId && <p className="break-all text-xs text-violet-200">Purchase reference: {order.purchaseId}</p>}
            <div className="flex flex-wrap gap-2"><button type="button" className={button} onClick={() => setBill(order)}>View / share this bill</button>{onOpenOrder && <button type="button" className={button} onClick={() => onOpenOrder(order)}>Manage bill / payment</button>            }{            onStartBill && (order.billKind === 'product' || !order.billKind && order.unifiedCheckout) && !!order.items?.length && order.status !== 'Cancelled' && <button type="button" className={button} onClick={() => onStartBill('tailoring', customer, order)}>Add linked tailoring</button>}</div>
          </article>)}
          {canLink && !!unlinkedOrders.length && <details className="rounded-xl border border-amber-800 p-3"><summary className="min-h-11 cursor-pointer text-sm text-amber-200">Link an existing unassigned bill</summary><p className="text-xs text-emerald-200">Verify the bill belongs to this person. Matching names are not proof. This changes the customer link only, not the issued receipt.</p><select aria-label="Unlinked bill" className={field} value={linkId} onChange={event => setLinkId(event.target.value)}><option value="">Choose a verified bill</option>{unlinkedOrders.map(order => <option key={order.id} value={order.id}>{order.orderNumber} · {order.customerName} · {order.phone || order.customerPhone || 'No phone'}</option>)}</select><textarea aria-label="Customer bill link reason" className={field} value={linkReason} maxLength={1000} onChange={event => setLinkReason(event.target.value)} placeholder="How did you verify ownership?" /><button type="button" className={button} disabled={busy || !linkId || !linkReason.trim()} onClick={() => void save('link', { orderId: linkId, reason: linkReason.trim() })}>Confirm verified customer link</button></details>}
        </section>}
        {tab === 'Tailoring requests' && <section className="space-y-3">
          {!requests.length && <p className="text-sm text-emerald-200">No tailoring requests yet. Each new request gets its own bill.</p>}
          {requests.map(order => <article key={order.id} className="space-y-3 rounded-2xl border border-violet-800 p-3"><h3 className="font-bold text-violet-100">{order.orderNumber} · {order.garments?.length || 0} garment job(s)</h3><p className="text-xs text-emerald-200">{money(customerPending(order))} pending · {order.status}</p>{(order.garments || []).map(job => <details key={job.id} className="rounded-xl border border-emerald-800 p-3"><summary className="min-h-11 cursor-pointer text-sm">{job.type} × {job.quantity} · {tailoringStage(job, order)}<span className="block text-xs text-emerald-200">Tailor: {job.tailorName || 'Not assigned'} · Due {job.dueDate}</span></summary><TailoringJobProgress key={`${order.id}:${job.id}`} order={order} job={job} onSaved={async updated => { setOrders(previous => previous.map(entry => entry.id === updated.id ? updated : entry));           if (onRefresh) { try { await onRefresh() } catch (failure) { setError(`Tailoring stage saved, but list refresh failed: ${failure instanceof Error ? failure.message : 'Reload the customer.'}`) } } }} /></details>)}{onOpenOrder && <button type="button" className={button} onClick={() => onOpenOrder(order)}>Measurements, payment & request details</button>}</article>)}
        </section>}
        {tab === 'Measurements' && <section className="space-y-3">
          <p className="text-xs text-emerald-200">Full garment worksheets and photos from linked orders. Revisions create a new profile; they never silently overwrite sent-job measurements.</p>
          {profiles.map((profile, index) => <article key={index} className="rounded-xl border border-lime-800 p-3 text-xs"><strong>Current confirmed: {profile.garmentType}</strong> · {profile.measurementUnit} · {profile.confirmedAt}<p>{Object.entries(profile.measurements).filter(([, value]) => value).map(([key, value]) => `${stitchingMeasurementLabel(key)}: ${value}`).join(' · ')}</p></article>)}
          {Object.values(customer.appMeasurementsByGarment || {}).map(entry => <article key={entry.garmentType} className="space-y-2 rounded-xl border-2 border-amber-400 bg-amber-950/40 p-3 text-xs">
            <p><strong className="text-amber-200">From the Customer App · {entry.garmentType}</strong> · {entry.measurementUnit} · {new Date(entry.savedAt).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' })}</p>
            <p className="text-amber-100">Self-measured by the customer — check before cutting.</p>
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">{Object.entries(entry.measurements).map(([key, value]) => <div key={key} className="rounded-lg bg-gray-950 p-2"><p className="text-amber-200">{stitchingMeasurementLabel(key)}</p><strong className="text-sm">{value} {entry.measurementUnit}</strong></div>)}</div>
            {canEdit && <button type="button" className={button} onClick={() => editMeasurements({ garmentType: entry.garmentType, measurements: entry.measurements, measurementUnit: entry.measurementUnit })}>Review & save as confirmed profile</button>}
          </article>)}
          {canEdit && <button type="button" className={button} disabled={loading} onClick={() => editMeasurements()}>Add measurement profile</button>}
          {editingMeasurements && <fieldset disabled={busy} className="space-y-3 rounded-2xl border border-violet-700 p-3">
            <label className="block text-xs">Garment<select aria-label="Measurement garment" className={field} value={garmentType} onChange={event => { setGarmentType(event.target.value); setConfirmed(false) }}>{Array.from(new Set([...Object.keys(STITCHING_MEASUREMENTS), garmentType])).map(type => <option key={type}>{type}</option>)}</select></label>
            <label className="block text-xs">Units<select aria-label="Customer measurement units" className={field} value={unit} onChange={event => { setUnit(event.target.value === 'cm' ? 'cm' : 'in'); setConfirmed(false) }}><option value="in">Inches</option><option value="cm">Centimetres</option></select></label>
            <div className="grid grid-cols-2 gap-2">{fields.map(key => <label key={key} className="text-xs">{stitchingMeasurementLabel(key)} · {unit}<input aria-label={`Customer measurement ${key}`} className={field} value={measurements[key] || ''} maxLength={40} onChange={event => { setMeasurements(previous => ({ ...previous, [key]: event.target.value })); setConfirmed(false) }} /></label>)}</div>
            <label className={`${button} block text-center`}>Measurement sheet photos<input type="file" className="sr-only" accept="image/*" multiple aria-label="Customer measurement photos" onChange={async event => {
              const files = Array.from(event.target.files || []); event.target.value = ''
              if (!files.length) return
              setBusy(true); setError('')
              try {
                if (measurementPhotos.length + files.length > 4) throw new Error('Use up to four measurement sheet photos')
                const images = await Promise.all(files.map(file => compressImage(file, 1600, 1600, 0.8)))
                if (images.some(image => image.length > 2_000_000)) throw new Error('Crop the measurement photo before uploading')
                setMeasurementPhotos(previous => [...previous, ...images]); setConfirmed(false)
              } catch (failure) { setError(failure instanceof Error ? failure.message : 'Could not load measurement photos') }
              finally { setBusy(false) }
            }} /></label>
            <div className="flex flex-wrap gap-2">{measurementPhotos.map((photo, index) => <button key={index} type="button" aria-label={`Remove measurement photo ${index + 1}`} onClick={() => { setMeasurementPhotos(previous => previous.filter((_, position) => position !== index)); setConfirmed(false) }}><img src={photo} alt={`Measurement sheet ${index + 1}`} className="h-20 w-20 rounded object-cover" /></button>)}</div>
            <label className="flex min-h-11 items-center gap-2 text-xs"><input aria-label="Confirm customer measurement profile" type="checkbox" checked={confirmed} onChange={event => setConfirmed(event.target.checked)} />Staff reviewed these measurements. Use this as the current profile for this garment.</label>
            <div className="flex gap-2"><button type="button" className={button} disabled={!confirmed || !Object.values(measurements).some(value => value.trim())} onClick={async () => { if (await save('measurement', { garmentType, measurements, measurementUnit: unit, measurementPhotos, confirmed })) setEditingMeasurements(false) }}>Save confirmed profile</button><button type="button" className={button} onClick={() => setEditingMeasurements(false)}>Cancel</button></div>
          </fieldset>}
          {!records.length && !profiles.length && !Object.keys(customer.appMeasurementsByGarment || {}).length && <p className="text-sm text-emerald-200">No measurements found on linked orders. Reload or verify any unlinked historical bills.</p>}
          {records.map((record, index) => <details key={record.id || index} className="space-y-3 rounded-xl border border-emerald-800 p-3"><summary className="min-h-11 cursor-pointer font-bold">{record.garmentType} · {record.orderNumber || 'Profile revision'}<span className="block text-xs font-normal text-emerald-200">{record.confirmedAt || record.takenAt} · {record.measurementUnit} · {record.measurementsConfirmed || record.confirmedAt ? 'Confirmed' : 'Not confirmed'}</span></summary><div className="grid grid-cols-2 gap-2">{Object.entries(record.measurements || {}).filter(([, value]) => String(value).trim()).map(([key, value]) => <div key={key} className="rounded-lg bg-gray-950 p-3"><p className="text-xs text-emerald-200">{stitchingMeasurementLabel(key)}</p><strong className="text-sm">{value} {record.measurementUnit}</strong></div>)}</div><div className="flex flex-wrap gap-2">{(record.measurementPhotos || []).map((photo, photoIndex) => <a key={photoIndex} href={photo} target="_blank" rel="noreferrer"><img src={photo} alt={`Measurement sheet ${photoIndex + 1}`} className="h-24 w-24 rounded-lg object-cover" /></a>)}</div>{canEdit && <button type="button" className={button} onClick={() => editMeasurements(record)}>Create revised profile from this set</button>}</details>)}
        </section>}
      </div>
      {bill && <ReadymadeBill order={orderReceipt(bill)} onClose={() => setBill(null)} />}
    </div>
  </div>
}
