'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import { ChevronDown, RefreshCw } from 'lucide-react'
import PhysicalLabelsModal from '../PhysicalLabelsModal'
import InvoicePicker from '../InvoicePicker'
import type { StockReceiptRequest } from '@/lib/stock-receipt'
import { createReadPollingPolicy } from '@/lib/read-polling'
import MaterialPhoto from './MaterialPhoto'

const card = 'rounded-2xl border border-emerald-800 bg-emerald-950/40 p-4'
const input = 'min-h-11 w-full rounded-lg border border-emerald-700 bg-emerald-950 px-3 text-sm text-white'
const button = 'min-h-11 rounded-lg px-4 text-sm font-bold disabled:opacity-40'
const storeName = (id: string) => id === 'br' ? 'Poshakh BR' : id === 'fc' ? 'Poshakh FC' : id === 'both' ? 'FC + BR (can switch)' : 'Online (Readymades)'
const when = (value?: string | null) => value ? new Date(value).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' }) : ''
const inr = (value: number) => Number(value || 0).toLocaleString('en-IN', { style: 'currency', currency: 'INR' })

async function api(path: string, body?: unknown) {
  const response = await fetch(path, body === undefined
    ? { credentials: 'include', cache: 'no-store' }
    : { method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
  const result = await response.json().catch(() => ({}))
  if (!response.ok) throw new Error(result.error || 'Request failed')
  return result
}

function SetupNotice() {
  return <p role="alert" className="rounded-xl border border-amber-700 bg-amber-950/40 p-3 text-sm text-amber-100">Team setup is pending. The admin needs to run the Master Offline team SQL migration in Supabase.</p>
}

type ReceiptChanges = Pick<StockReceiptRequest, 'productId' | 'quantity' | 'size' | 'variants' | 'reference' | 'invoiceId' | 'unitCost'>
type ApprovalEdit = { id: string; receipt: StockReceiptRequest; products: { id: string; name: string; imageUrl?: string | null }[] }

function StockApprovalEditor({ edit, busy, onCancel, onApprove }: {
  edit: ApprovalEdit; busy: boolean; onCancel: () => void; onApprove: (receipt: ReceiptChanges) => void
}) {
  const [productId, setProductId] = useState(edit.receipt.productId)
  const [quantity, setQuantity] = useState(String(edit.receipt.quantity))
  const [size, setSize] = useState(edit.receipt.size || '')
  const [variants, setVariants] = useState(Object.entries(edit.receipt.variants || {}).map(([size, quantity]) => ({ size, quantity: String(quantity) })))
  const [reference, setReference] = useState(edit.receipt.reference || '')
  const [invoiceId, setInvoiceId] = useState(edit.receipt.invoiceId || 'none')
  const [unitCost, setUnitCost] = useState(edit.receipt.unitCost == null ? '' : String(edit.receipt.unitCost))
  const [error, setError] = useState('')
  const selectedProduct = edit.products.find(product => product.id === productId)
  return <form aria-label="Edit stock approval" className="mt-3 space-y-3 border-t border-emerald-800 pt-3" onSubmit={event => {
    event.preventDefault()
    setError('')
    if (new Set(variants.map(row => row.size.trim().toLowerCase())).size !== variants.length || variants.some(row => !row.size.trim())) {
      setError('Use a unique, non-empty name for each size.'); return
    }
    const sizes = variants.length ? Object.fromEntries(variants.map(row => [row.size.trim(), Number(row.quantity)])) : null
    onApprove({ productId, quantity: sizes ? Object.values(sizes).reduce((sum, value) => sum + value, 0) : Number(quantity),
      size: size.trim() || null, variants: sizes, reference: reference.trim() || null,
      invoiceId: invoiceId === 'none' ? null : invoiceId || null, unitCost: unitCost.trim() === '' ? null : Number(unitCost) })
  }}>
    <p className="text-xs text-emerald-200">Correct this receipt before stock and labels are created. Destination stays {storeName(edit.receipt.locationType)}. Product name, photo and selling price are managed in Stock.</p>
    <fieldset disabled={busy} className="space-y-3">
      <label className="block text-xs text-emerald-200">Product<select aria-label="Approval product" className={input} value={productId} onChange={event => setProductId(event.target.value)} required>
        {!edit.products.some(product => product.id === productId) && <option value={productId}>Original product (unavailable; choose another)</option>}
        {edit.products.map(product => <option key={product.id} value={product.id}>{product.name}</option>)}
      </select></label>
      <div className="space-y-2">
        <p className="text-xs text-emerald-200">Product photo · click to enlarge</p>
        <div className="h-36 w-28">
          <MaterialPhoto src={selectedProduct?.imageUrl || undefined} name={selectedProduct?.name || 'Selected product'} enlarge />
        </div>
      </div>
      {variants.length ? <div className="space-y-2">
        {variants.map((row, index) => <div key={index} className="flex gap-2">
          <input aria-label={`Size ${index + 1}`} required maxLength={40} className={input} value={row.size} onChange={event => setVariants(previous => previous.map((item, i) => i === index ? { ...item, size: event.target.value } : item))} />
          <input aria-label={`Size quantity ${index + 1}`} required type="number" min="0" max="500" step="1" className={input} value={row.quantity} onChange={event => setVariants(previous => previous.map((item, i) => i === index ? { ...item, quantity: event.target.value } : item))} />
          <button type="button" className={`${button} text-red-200`} onClick={() => setVariants(previous => previous.filter((_, i) => i !== index))}>Remove</button>
        </div>)}
        <button type="button" className={`${button} border border-emerald-700`} onClick={() => setVariants(previous => [...previous, { size: '', quantity: '1' }])}>Add size</button>
      </div> : <div className="grid gap-3 sm:grid-cols-2">
        <label className="text-xs text-emerald-200">Quantity / metres<input aria-label="Approval quantity" required type="number" min="0.001" step="0.001" className={input} value={quantity} onChange={event => setQuantity(event.target.value)} /></label>
        <label className="text-xs text-emerald-200">Size (pieces only)<input aria-label="Approval size" maxLength={40} className={input} value={size} onChange={event => setSize(event.target.value)} /></label>
      </div>}
      <label className="block text-xs text-emerald-200">Reference / notes<input aria-label="Approval reference" className={input} maxLength={1000} value={reference} onChange={event => setReference(event.target.value)} /></label>
      <InvoicePicker invoiceId={invoiceId} onInvoiceChange={setInvoiceId} unitCost={unitCost} onUnitCostChange={setUnitCost} />
      {error && <p role="alert" className="text-sm text-red-300">{error}</p>}
      <div className="flex gap-2">
        <button type="submit" className={`${button} bg-lime-400 text-emerald-950`}>{busy ? 'Approving...' : 'Save changes & approve'}</button>
        <button type="button" onClick={onCancel} className={`${button} border border-emerald-700`}>Cancel editing</button>
      </div>
    </fieldset>
  </form>
}

export function ApprovalsPanel({ canApprove, onChanged }: { canApprove: boolean; onChanged?: () => void }) {
  const [requests, setRequests] = useState<any[]>([])
  const [ready, setReady] = useState(true)
  const [showAll, setShowAll] = useState(false)
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState('')
  const [error, setError] = useState('')
  const [message, setMessage] = useState('')
  const [rejecting, setRejecting] = useState<{ id: string; note: string } | null>(null)
  const [labels, setLabels] = useState<any[]>([])
  const [editing, setEditing] = useState<ApprovalEdit | null>(null)
  const loadSequence = useRef(0)

  const load = useCallback(async () => {
    const sequence = ++loadSequence.current
    try {
      const result = await api(`/api/team/approvals${showAll ? '?status=all' : ''}`)
      if (sequence !== loadSequence.current) return false
      setReady(result.ready !== false)
      setRequests(result.requests || [])
      setError('')
      return true
    } catch (failure) {
      if (sequence === loadSequence.current) setError((failure as Error).message)
      return false
    } finally { if (sequence === loadSequence.current) setLoading(false) }
  }, [showAll])
  useEffect(() => { void load() }, [load])
  useEffect(() => {
    if (busy || editing || rejecting) return
    const policy = createReadPollingPolicy()
    policy.success()
    const refresh = async () => {
      if (!policy.start(document.visibilityState === 'visible')) return
      if (await load()) policy.success()
      else policy.failure()
    }
    const timer = window.setInterval(refresh, 60000)
    window.addEventListener('focus', refresh)
    document.addEventListener('visibilitychange', refresh)
    return () => {
      window.clearInterval(timer)
      window.removeEventListener('focus', refresh)
      document.removeEventListener('visibilitychange', refresh)
    }
  }, [load, busy, editing, rejecting])

  const editRequest = async (id: string) => {
    setBusy(id); setError('')
    try {
      const result = await api(`/api/team/approvals?id=${encodeURIComponent(id)}`)
      setEditing({ id, receipt: result.receipt, products: result.products })
      setRejecting(null)
    } catch (failure) { setError((failure as Error).message) } finally { setBusy('') }
  }

  const decide = async (id: string, decision: 'approve' | 'reject', note = '', receipt?: ReceiptChanges) => {
    loadSequence.current++
    setBusy(id); setError(''); setMessage('')
    try {
      const result = await api('/api/team/approvals', { id, decision, note, ...(receipt ? { receipt } : {}) })
      setRequests(previous => showAll
        ? previous.map(item => item.id === id ? { ...item, status: result.status, decision_note: note } : item)
        : previous.filter(item => item.id !== id))
      if (decision === 'approve') {
        const units = (result.units || []).map((unit: any) => ({ barcode: unit.barcode, itemName: unit.item_name, size: unit.size || undefined }))
        setMessage(`Approved. ${units.length} label${units.length === 1 ? '' : 's'} ready to print.`)
        if (units.length) setLabels(units)
      } else setMessage('Rejected. No stock was added.')
      onChanged?.()
      setRejecting(null)
      setEditing(null)
      void load()
    } catch (failure) { setError((failure as Error).message) } finally { setBusy('') }
  }

  const pending = requests.filter(item => item.status === 'pending')
  return (
    <section aria-label="Approvals" className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-lg font-bold text-white">{canApprove ? 'Approvals' : 'My stock requests'}</h2>
          <p className="text-xs text-emerald-300">{canApprove ? 'Stock added by staff becomes saleable and gets labels only after approval.' : 'Stock you add waits here until the manager or admin approves it.'}</p>
        </div>
        <div className="flex gap-2">
          <button type="button" onClick={() => setShowAll(value => !value)} className={`${button} border border-emerald-700 text-emerald-100`}>{showAll ? 'Pending only' : 'Show history'}</button>
          <button type="button" aria-label="Refresh approvals" onClick={() => void load()} className={`${button} border border-emerald-700 text-emerald-100`}><RefreshCw className="h-4 w-4" /></button>
        </div>
      </div>
      {!ready && <SetupNotice />}
      {error && <p role="alert" className="text-sm text-red-300">{error}</p>}
      {message && <p role="status" className="text-sm text-lime-300">{message}</p>}
      {loading ? <p className="text-sm text-emerald-300">Loading…</p> : !requests.length ? <p className={`${card} text-sm text-emerald-200`}>{showAll ? 'No requests yet.' : 'Nothing waiting. 🎉'}</p> : (
        <ul className="space-y-2">
          {requests.map(item => (
            <li key={item.id} className={card}>
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="min-w-0">
                  <p className="font-bold text-white">{item.summary}</p>
                  <p className="text-xs text-emerald-300">{storeName(item.store_id)} · by {item.requested_by} ({item.requested_team_role}) · {when(item.created_at)}</p>
                  {item.status !== 'pending' && <p className={`mt-1 text-xs font-bold ${item.status === 'approved' ? 'text-lime-300' : 'text-red-300'}`}>{item.status === 'approved' ? 'Approved' : 'Rejected'} by {item.decided_by} · {when(item.decided_at)}{item.decision_note ? ` · ${item.decision_note}` : ''}</p>}
                  {item.status === 'pending' && item.decision_note && <p className="mt-1 text-xs text-amber-300">{item.decision_note}</p>}
                </div>
                {item.status === 'pending' && (item.canDecide
                  ? <div className="flex gap-2">
                      {item.canEdit && <button type="button" disabled={!!busy || !!editing} onClick={() => void editRequest(item.id)} className={`${button} border border-lime-500 text-lime-200`}>Edit &amp; approve</button>}
                      <button type="button" disabled={!!busy || !!editing} onClick={() => void decide(item.id, 'approve')} className={`${button} bg-lime-400 text-emerald-950`}>{busy === item.id ? 'Saving…' : 'Approve'}</button>
                      <button type="button" disabled={!!busy || !!editing} onClick={() => setRejecting({ id: item.id, note: '' })} className={`${button} border border-red-800 text-red-200`}>Reject</button>
                    </div>
                  : <span className="rounded-full bg-amber-900/50 px-3 py-1 text-xs font-bold text-amber-200">Waiting for {item.store_id === 'br' && item.requested_team_role === 'staff' ? 'manager/admin' : 'admin'}</span>)}
              </div>
              {item.imageUrl && editing?.id !== item.id && <div className="mt-3 h-36 w-28"><MaterialPhoto src={item.imageUrl} name={item.summary || 'Submitted product'} enlarge /></div>}
              {editing && editing.id === item.id && <StockApprovalEditor key={item.id} edit={editing} busy={!!busy} onCancel={() => setEditing(null)} onApprove={receipt => void decide(item.id, 'approve', '', receipt)} />}
              {rejecting?.id === item.id && (
                <div className="mt-3 flex flex-wrap gap-2">
                  <input aria-label="Reason for rejecting" className={`${input} flex-1`} value={rejecting?.note ?? ''} maxLength={300} placeholder="Reason (e.g. wrong quantity)" onChange={event => setRejecting({ id: item.id, note: event.target.value })} />
                  <button type="button" disabled={!!busy || !rejecting?.note.trim()} onClick={() => void decide(item.id, 'reject', rejecting?.note ?? '')} className={`${button} bg-red-700 text-white`}>Confirm reject</button>
                  <button type="button" onClick={() => setRejecting(null)} className={`${button} text-emerald-200`}>Cancel</button>
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
      {!showAll && pending.length > 0 && canApprove && <p className="text-xs text-emerald-400">{pending.length} waiting</p>}
      {labels.length > 0 && <div className="relative z-[100]"><PhysicalLabelsModal labels={labels} onClose={() => setLabels([])} /></div>}
    </section>
  )
}

export function ShiftCashPanel({ storeId, isAdmin }: { storeId: 'fc' | 'br'; isAdmin: boolean }) {
  const [counts, setCounts] = useState<any[]>([])
  const [ready, setReady] = useState(true)
  const [amount, setAmount] = useState('')
  const [notes, setNotes] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [message, setMessage] = useState('')

  const load = useCallback(async () => {
    try {
      const result = await api('/api/team/cash-counts')
      setReady(result.ready !== false)
      setCounts(result.counts || [])
    } catch (failure) { setError((failure as Error).message) }
  }, [])
  useEffect(() => { void load() }, [load])

  const save = async () => {
    setBusy(true); setError(''); setMessage('')
    try {
      await api('/api/team/cash-counts', { storeId, amount: amount.trim() === '' ? '' : Number(amount), notes })
      setAmount(''); setNotes('')
      setMessage('Cash count saved.')
      await load()
    } catch (failure) { setError((failure as Error).message) } finally { setBusy(false) }
  }

  return (
    <section aria-label="Shift cash count" className="space-y-3">
      <div>
        <h2 className="text-lg font-bold text-white">Shift cash count</h2>
        <p className="text-xs text-emerald-300">Count the cash in the {storeName(storeId)} drawer at the end of the shift and record it here.</p>
      </div>
      {!ready && <SetupNotice />}
      <div className={`${card} space-y-3`}>
        <label className="block text-xs font-bold text-emerald-200">Cash counted (₹)
          <input className={input} type="number" inputMode="decimal" min="0" step="1" value={amount} onChange={event => setAmount(event.target.value)} placeholder="0" />
        </label>
        <label className="block text-xs font-bold text-emerald-200">Notes (optional)
          <input className={input} value={notes} maxLength={500} onChange={event => setNotes(event.target.value)} placeholder="e.g. ₹500 given to tailor" />
        </label>
        <button type="button" disabled={busy || amount.trim() === ''} onClick={() => void save()} className={`${button} w-full bg-lime-400 text-emerald-950`}>{busy ? 'Saving…' : 'Save cash count'}</button>
        {error && <p role="alert" className="text-sm text-red-300">{error}</p>}
        {message && <p role="status" className="text-sm text-lime-300">{message}</p>}
      </div>
      {counts.length > 0 && (
        <div className={card}>
          <h3 className="mb-2 text-sm font-bold text-lime-200">{isAdmin ? 'Recent counts (all stores)' : 'Your recent counts'}</h3>
          <ul className="divide-y divide-emerald-900 text-sm">
            {counts.map(count => (
              <li key={count.id} className="flex justify-between gap-2 py-2">
                <span className="min-w-0 text-emerald-100">{when(count.created_at)} · {storeName(count.store_id)} · {count.counted_by}{count.notes ? <span className="block truncate text-xs text-emerald-400">{count.notes}</span> : null}</span>
                <span className="shrink-0 font-bold text-white">{inr(count.counted_amount)}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  )
}

const ROLE_HELP: Record<string, string> = {
  manager: 'Online, FC, BR and FBA operations, including billing, stock, customer and staff approvals. Purchase costs, profit and financial reports remain hidden.',
  staff: 'One store, or FC + BR with a store switcher: billing, stitching, customers, stock lookup. Stock they add waits for approval. No discounts beyond offers, no money reports.',
}

export function TeamPanel() {
  const [members, setMembers] = useState<any[]>([])
  const [activity, setActivity] = useState<any[]>([])
  const [ready, setReady] = useState(true)
  const [form, setForm] = useState({ displayName: '', username: '', password: '', role: 'staff', storeId: 'br' })
  const [busy, setBusy] = useState('')
  const [error, setError] = useState('')
  const [message, setMessage] = useState('')
  const [resetting, setResetting] = useState<{ id: string; password: string } | null>(null)
  const [editingName, setEditingName] = useState<{ id: string; name: string } | null>(null)
  const [showActivity, setShowActivity] = useState(false)

  const load = useCallback(async () => {
    try {
      const result = await api('/api/team')
      setReady(result.ready !== false)
      setMembers(result.members || [])
      setActivity(result.activity || [])
    } catch (failure) { setError((failure as Error).message) }
  }, [])
  useEffect(() => { void load() }, [load])

  const act = async (key: string, body: Record<string, unknown>, done: string) => {
    setBusy(key); setError(''); setMessage('')
    try {
      await api('/api/team', body)
      setMessage(done)
      await load()
      return true
    } catch (failure) { setError((failure as Error).message); return false } finally { setBusy('') }
  }

  const create = async () => {
    const ok = await act('create', { action: 'create', ...form }, `Account created. Share the username "${form.username.trim().toLowerCase()}" and password with ${form.displayName || 'them'}.`)
    if (ok) setForm({ displayName: '', username: '', password: '', role: 'staff', storeId: form.storeId })
  }
  const hasManager = members.some(member => member.role === 'manager' && member.active)

  return (
    <section aria-label="Team" className="space-y-4">
      <div>
        <h2 className="text-lg font-bold text-white">Team</h2>
        <p className="text-xs text-emerald-300">Create sign-ins for your manager and staff. They log in on the same screen with their username and password.</p>
      </div>
      {!ready && <SetupNotice />}
      {error && <p role="alert" className="text-sm text-red-300">{error}</p>}
      {message && <p role="status" className="text-sm text-lime-300">{message}</p>}

      <details className={card} open={!members.length}>
        <summary className="flex min-h-11 cursor-pointer items-center justify-between text-sm font-bold text-lime-200">+ Add team member <ChevronDown className="h-4 w-4" /></summary>
        <div className="mt-3 grid gap-3 sm:grid-cols-2">
          <label className="text-xs font-bold text-emerald-200">Name shown on bills
            <input className={input} value={form.displayName} maxLength={60} onChange={event => setForm({ ...form, displayName: event.target.value })} placeholder="e.g. Priya" />
          </label>
          <label className="text-xs font-bold text-emerald-200">Username
            <input className={input} value={form.username} maxLength={32} autoCapitalize="none" autoComplete="off" onChange={event => setForm({ ...form, username: event.target.value.toLowerCase().replace(/\s/g, '') })} placeholder="e.g. priya.br" />
          </label>
          <label className="text-xs font-bold text-emerald-200">Password (6+ characters)
            <input className={input} type="text" value={form.password} maxLength={72} autoComplete="new-password" onChange={event => setForm({ ...form, password: event.target.value })} />
          </label>
          <div className="grid grid-cols-2 gap-2">
            <label className="text-xs font-bold text-emerald-200">Role
              <select className={input} value={form.role} onChange={event => setForm({ ...form, role: event.target.value, storeId: event.target.value === 'manager' ? 'br' : form.storeId })}>
                <option value="staff">Staff</option>
                <option value="manager" disabled={hasManager}>Manager{hasManager ? ' (taken)' : ''}</option>
              </select>
            </label>
            <label className="text-xs font-bold text-emerald-200">Store
              <select className={input} value={form.storeId} disabled={form.role === 'manager'} onChange={event => setForm({ ...form, storeId: event.target.value })}>
                <option value="br">Poshakh BR</option>
                <option value="fc">Poshakh FC</option>
                <option value="both">FC + BR (can switch)</option>
              </select>
            </label>
          </div>
          <p className="text-xs text-emerald-300 sm:col-span-2">{ROLE_HELP[form.role]}</p>
          <button type="button" disabled={busy === 'create' || !form.username || !form.password} onClick={() => void create()} className={`${button} bg-lime-400 text-emerald-950 sm:col-span-2`}>{busy === 'create' ? 'Creating…' : 'Create account'}</button>
        </div>
      </details>

      <ul className="space-y-2">
        {members.map(member => (
          <li key={member.id} className={`${card} ${member.active ? '' : 'opacity-60'}`}>
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div className="min-w-0">
                <p className="font-bold text-white">{member.display_name} <span className="text-xs font-normal text-emerald-300">@{member.username}</span></p>
                <p className="text-xs text-emerald-300">{member.role === 'manager' ? 'Operations manager · Online + FC + BR + FBA · costs/profit hidden' : `Staff · ${storeName(member.store_id)}`}{member.active ? '' : ' · Switched off'}</p>
                <p className="text-xs text-emerald-500">{member.last_login_at ? `Last sign-in ${when(member.last_login_at)}` : 'Never signed in'}</p>
              </div>
              <div className="flex flex-wrap gap-2">
                <button type="button" disabled={!!busy} onClick={() => setEditingName({ id: member.id, name: member.display_name })} className={`${button} border border-emerald-700 text-emerald-100`}>Edit name</button>
                <button type="button" disabled={!!busy} onClick={() => setResetting({ id: member.id, password: '' })} className={`${button} border border-emerald-700 text-emerald-100`}>Reset password</button>
                {member.active
                  ? <button type="button" disabled={!!busy} onClick={() => { if (window.confirm(`Switch off ${member.display_name}? They will be signed out immediately.`)) void act(member.id, { action: 'deactivate', id: member.id }, `${member.display_name} switched off.`) }} className={`${button} border border-red-800 text-red-200`}>Switch off</button>
                  : <button type="button" disabled={!!busy} onClick={() => void act(member.id, { action: 'activate', id: member.id }, `${member.display_name} switched on.`)} className={`${button} border border-lime-700 text-lime-200`}>Switch on</button>}
                {member.role === 'staff' && member.active && (
                  <select aria-label={`Store for ${member.display_name}`} disabled={!!busy} value={member.store_id} onChange={event => void act(member.id, { action: 'update', id: member.id, displayName: member.display_name, storeId: event.target.value }, `${member.display_name} moved to ${storeName(event.target.value)}.`)} className="min-h-11 rounded-lg border border-emerald-700 bg-emerald-950 px-2 text-sm text-white">
                    <option value="br">BR</option>
                    <option value="fc">FC</option>
                    <option value="both">FC + BR</option>
                  </select>
                )}
              </div>
              {editingName && editingName.id === member.id && (
                <form aria-label={`Edit name for ${member.username}`} className="mt-3 space-y-2" onSubmit={async event => {
                  event.preventDefault()
                  if (await act(member.id, { action: 'update', id: member.id, displayName: editingName.name }, 'Display name updated. Username and access are unchanged.')) setEditingName(null)
                }}>
                  <label className="block text-xs text-emerald-200">Display name
                    <input aria-label="Team display name" required maxLength={60} disabled={!!busy} className={input} value={editingName.name} onChange={event => setEditingName({ id: member.id, name: event.target.value })} />
                  </label>
                  <p className="text-xs text-emerald-300">Changes the name shown in the app. The sign-in username, permissions and historical activity stay unchanged.</p>
                  <div className="flex gap-2">
                    <button type="submit" disabled={!!busy || !editingName.name.trim()} className={`${button} bg-lime-400 text-emerald-950`}>Save name</button>
                    <button type="button" disabled={!!busy} onClick={() => setEditingName(null)} className={`${button} text-emerald-200`}>Cancel</button>
                  </div>
                </form>
              )}
            </div>
            {resetting?.id === member.id && (
              <div className="mt-3 flex flex-wrap gap-2">
                <input aria-label="New password" className={`${input} flex-1`} type="text" value={resetting?.password ?? ''} maxLength={72} autoComplete="new-password" placeholder="New password (6+ characters)" onChange={event => setResetting({ id: member.id, password: event.target.value })} />
                <button type="button" disabled={!!busy || (resetting?.password.length ?? 0) < 6} onClick={async () => { if (await act(member.id, { action: 'reset_password', id: member.id, password: resetting?.password ?? '' }, `Password changed for ${member.display_name}. They must sign in again.`)) setResetting(null) }} className={`${button} bg-lime-400 text-emerald-950`}>Save</button>
                <button type="button" onClick={() => setResetting(null)} className={`${button} text-emerald-200`}>Cancel</button>
              </div>
            )}
          </li>
        ))}
      </ul>

      <details className={card} open={showActivity} onToggle={event => setShowActivity((event.target as HTMLDetailsElement).open)}>
        <summary className="flex min-h-11 cursor-pointer items-center justify-between text-sm font-bold text-lime-200">Team activity <ChevronDown className="h-4 w-4" /></summary>
        {!activity.length ? <p className="text-sm text-emerald-300">No activity yet.</p> : (
          <ul className="mt-2 divide-y divide-emerald-900 text-xs">
            {activity.map(entry => (
              <li key={entry.id} className="py-2 text-emerald-100">
                <span className="text-emerald-400">{when(entry.created_at)}</span> · <b>{entry.actor}</b> {String(entry.action).replace(/_/g, ' ')}{entry.store_id ? ` · ${String(entry.store_id).toUpperCase()}` : ''}{entry.details?.summary ? ` · ${entry.details.summary}` : entry.details?.username ? ` · @${entry.details.username}` : ''}
              </li>
            ))}
          </ul>
        )}
      </details>
    </section>
  )
}
