'use client'

import React, { useRef, useState } from 'react'
import ScanCapture from '@/components/ScanCapture'
import { createUuid } from '@/lib/create-uuid'
import { tailoringStage, type CustomerOrder } from '@/lib/customer-tailoring'
import { parseTailorSlipCode } from '@/lib/tailor-slip'
import type { ProfitLine } from '@/lib/offline-profit'

type Outcome = 'received' | 'already' | 'not-sent' | 'unknown' | 'error'
interface ScanRow { key: string; orderId: string; jobId: string; title: string; tailorName: string; outcome: Outcome; message: string }
interface Payment { amount: number; paid_at: string }

const money = (value: number) => value.toLocaleString('en-IN', { style: 'currency', currency: 'INR', maximumFractionDigits: 0 })
const payable = (stage: string) => ['Received from tailor', 'QC', 'Ready', 'Delivered'].includes(stage)
const tone: Record<Outcome, string> = {
  received: 'bg-lime-900 text-lime-100', already: 'bg-sky-950 text-sky-100',
  'not-sent': 'bg-amber-950 text-amber-100', unknown: 'bg-red-950 text-red-100', error: 'bg-red-950 text-red-100',
}

export default function TailorSlipScanner({ orders, isAdmin, lines, payments, onReceived, onPay }: {
  orders: CustomerOrder[]; isAdmin: boolean
  lines: Map<string, ProfitLine> | null; payments: Map<string, Payment> | null
  onReceived: (order: CustomerOrder) => void
  onPay: (line: ProfitLine, amount: number, reference: string) => Promise<string | null>
}) {
  const [rows, setRows] = useState<ScanRow[]>([])
  const [references, setReferences] = useState<Record<string, string>>({})
  const [paying, setPaying] = useState('')
  const [payResult, setPayResult] = useState<Record<string, string>>({})
  const queue = useRef(Promise.resolve())
  const seen = useRef(new Set<string>())
  const latest = useRef(new Map<string, CustomerOrder>())
  const ordersRef = useRef(orders)
  ordersRef.current = orders

  const add = (row: ScanRow) => setRows(previous => [row, ...previous])

  async function handle(value: string) {
    const code = parseTailorSlipCode(value)
    if (!code) return add({ key: createUuid(), orderId: '', jobId: '', title: value.slice(0, 60), tailorName: '', outcome: 'unknown', message: 'Not a tailor copy QR code.' })
    const key = `${code.orderId}:${code.jobId}`
    if (seen.current.has(key)) return
    const order = latest.current.get(code.orderId) || ordersRef.current.find(entry => entry.id === code.orderId)
    const job = order?.garments?.find(entry => entry.id === code.jobId)
    if (!order || !job) return add({ key, orderId: code.orderId, jobId: code.jobId, title: 'Unknown outfit', tailorName: '', outcome: 'unknown', message: 'This slip is not from this store, or the list needs a refresh.' })
    seen.current.add(key)
    const title = `${order.customerName || 'Customer'} · ${order.orderNumber} · ${job.type} × ${job.quantity}`
    const tailorName = job.tailorName || ''
    const stage = order.status === 'Cancelled' ? 'Cancelled' : tailoringStage(job, order)
    if (stage !== 'Sent to tailor') {
      const message = payable(stage) ? `Already received (now ${stage}).` : stage === 'Cancelled' ? 'This order is cancelled.' : stage === 'Rework' ? 'Marked for rework. Mark it sent to the tailor again first.' : `Not marked sent to tailor yet (now ${stage}). Mark it sent first.`
      return add({ key, orderId: order.id, jobId: job.id, title, tailorName, outcome: payable(stage) ? 'already' : 'not-sent', message })
    }
    try {
      const response = await fetch('/api/fc/tailoring', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ orderId: order.id, jobId: job.id, action: 'receive', tailorName, photos: [], reason: '',
          expectedRevision: order.checkoutRevision ?? order.updatedAt ?? order.createdAt, requestId: createUuid() }),
      })
      const result = await response.json()
      if (!response.ok || !result.order) throw new Error(result.error || 'Not saved')
      latest.current.set(order.id, result.order)
      onReceived(result.order)
      add({ key, orderId: order.id, jobId: job.id, title, tailorName, outcome: 'received', message: `Marked received from ${tailorName || 'tailor'}.` })
    } catch (failure) {
      seen.current.delete(key)
      add({ key: createUuid(), orderId: order.id, jobId: job.id, title, tailorName, outcome: 'error', message: `Not saved: ${failure instanceof Error ? failure.message : 'check the connection'}. Scan again to retry.` })
    }
  }

  const onScanned = (value: string) => { queue.current = queue.current.then(() => handle(value)) }

  const groups = new Map<string, { line: ProfitLine | undefined; row: ScanRow; paid: boolean; amount: number | null }[]>()
  if (isAdmin) for (const row of rows) {
    if (!['received', 'already'].includes(row.outcome) || !row.tailorName) continue
    const line = lines?.get(`${row.orderId}:${row.jobId}`)
    const payment = payments?.get(`${row.orderId}:${row.jobId}`)
    const amount = payment ? Number(payment.amount) : line && line.unitCost !== null ? Math.round(line.unitCost * line.quantity * 100) / 100 : null
    groups.set(row.tailorName, [...groups.get(row.tailorName) || [], { line, row, paid: !!payment, amount }])
  }

  async function payTailor(name: string) {
    const items = (groups.get(name) || []).filter(item => !item.paid && item.line && item.amount !== null)
    setPaying(name)
    const failures: string[] = []
    for (const item of items) {
      const error = await onPay(item.line as ProfitLine, item.amount as number, references[name] || '')
      if (error) failures.push(`${item.row.title}: ${error}`)
    }
    setPaying('')
    setPayResult(previous => ({ ...previous, [name]: failures.length ? `Paid ${items.length - failures.length} of ${items.length}. ${failures.join(' · ')}` : `Paid ${items.length} outfit(s).` }))
  }

  const received = rows.filter(row => row.outcome === 'received').length
  return <section aria-label="Scan returned tailor copies" className="space-y-4 rounded-2xl border border-gray-800 bg-[#111] p-3 text-white sm:p-4">
    <div>
      <h3 className="text-lg font-black">Scan returned tailor copies</h3>
      <p className="text-sm text-gray-400">When the tailor brings an outfit back with its tailor copy, scan the QR code on the copy. The outfit is marked received from the tailor. Scan as many as you like.</p>
    </div>
    <ScanCapture onScanned={onScanned} />
    {rows.length > 0 && <div className="space-y-2">
      <div className="flex items-center justify-between gap-2">
        <p className="text-xs font-bold uppercase tracking-wide text-gray-400">This batch · {received} newly received · {rows.length} scanned</p>
        <button type="button" className="min-h-11 rounded-lg border border-gray-700 px-3 text-sm text-gray-200" onClick={() => { setRows([]); seen.current.clear(); setPayResult({}) }}>Start new batch</button>
      </div>
      <ul className="space-y-2">
        {rows.map(row => <li key={row.key} className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-black/40 p-2 text-sm">
          <span className="min-w-0"><strong className="block text-white">{row.title}</strong><span className="text-xs text-gray-400">Tailor: {row.tailorName || 'Not assigned'}</span></span>
          <span className={`rounded-full px-3 py-1 text-xs font-bold ${tone[row.outcome]}`}>{row.message}</span>
        </li>)}
      </ul>
    </div>}
    {isAdmin && groups.size > 0 && <div className="space-y-3 border-t border-gray-800 pt-3">
      <h4 className="font-black">Pay tailors for this batch</h4>
      {!lines && <p className="text-sm text-gray-400">Loading tailor costs…</p>}
      {Array.from(groups.entries()).map(([name, items]) => {
        const due = items.filter(item => !item.paid && item.amount !== null)
        const missing = items.filter(item => !item.paid && item.amount === null).length
        const total = due.reduce((sum, item) => sum + (item.amount || 0), 0)
        return <div key={name} className="space-y-2 rounded-xl border border-gray-800 p-3">
          <div className="flex flex-wrap items-baseline justify-between gap-2"><strong className="text-lime-300">{name}</strong><span className="text-sm text-gray-300">{items.length} outfit(s) in batch</span></div>
          <ul className="space-y-1 text-sm">
            {items.map(item => <li key={item.row.key} className="flex justify-between gap-2">
              <span className="min-w-0 text-gray-200">{item.row.title}</span>
              <span className={item.paid ? 'text-lime-300' : item.amount === null ? 'text-amber-300' : 'text-white'}>{item.paid ? `✓ Already paid ${money(item.amount || 0)}` : item.amount === null ? 'Cost not set' : money(item.amount)}</span>
            </li>)}
          </ul>
          {missing > 0 && <p className="text-xs text-amber-200">{missing} outfit(s) have no tailor cost. Set it on the Tailor cost per outfit tab or on the job card, then come back. They are left out of this payment.</p>}
          {due.length > 0 ? <div className="flex flex-wrap gap-2">
            <input aria-label={`Payment reference for ${name}`} className="min-h-11 flex-1 rounded-lg border border-gray-800 bg-black px-3 text-sm text-white" placeholder="Reference (cash, UPI ID…) optional" value={references[name] || ''} onChange={event => setReferences(previous => ({ ...previous, [name]: event.target.value }))} />
            <button type="button" disabled={!!paying} className="min-h-11 rounded-lg bg-lime-300 px-4 text-sm font-black text-black disabled:opacity-50" onClick={() => void payTailor(name)}>{paying === name ? 'Recording…' : `Pay ${name} ${money(total)}`}</button>
          </div> : <p className="text-xs text-gray-400">Nothing left to pay in this batch.</p>}
          {payResult[name] && <p role="status" className="text-xs text-lime-200">{payResult[name]}</p>}
        </div>
      })}
    </div>}
  </section>
}
