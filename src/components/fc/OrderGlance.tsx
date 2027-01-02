'use client'

import React from 'react'
import { indiaDate } from '@/lib/offline-order-dates'

const dayMs = 86400000

export function dueStatus(dueDate?: string, stage?: string) {
  if (!dueDate) return { label: 'No due date', tone: 'muted' }
  if (stage === 'Delivered') return { label: 'Delivered', tone: 'done' }
  const days = Math.round((Date.parse(`${dueDate.slice(0, 10)}T00:00:00Z`) - Date.parse(`${indiaDate()}T00:00:00Z`)) / dayMs)
  if (!Number.isFinite(days)) return { label: `Due ${dueDate}`, tone: 'muted' }
  if (days < 0) return { label: `${-days} day${days === -1 ? '' : 's'} overdue`, tone: 'late' }
  if (days === 0) return { label: 'Due today', tone: 'soon' }
  return { label: `Due in ${days} day${days === 1 ? '' : 's'}`, tone: days <= 2 ? 'soon' : 'ok' }
}

export const prettyDate = (date?: string) => {
  const parsed = date ? new Date(`${date.slice(0, 10)}T12:00:00+05:30`) : null
  return parsed && !Number.isNaN(parsed.getTime()) ? parsed.toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short', year: 'numeric' }) : '—'
}

export interface GlanceJob {
  id: string
  type: string
  quantity?: number
  stage: string
  steps: readonly string[]
  dueDate?: string
  thumb?: string
}

export default function OrderGlance({ status, statusTone, orderedOn, takenBy, money, total, paid, cancelled, jobs, onJob }: {
  status: string
  statusTone: string
  orderedOn?: string
  takenBy?: string
  money?: (value: number) => string
  total: number
  paid: number
  cancelled?: boolean
  jobs: GlanceJob[]
  onJob?: (job: GlanceJob) => void
}) {
  return <section aria-label="Order at a glance" className="order-glance">
    <div className="order-glance-chips">
      <span data-tone={statusTone}>{status}</span>
      {orderedOn && <span>Ordered {prettyDate(orderedOn)}</span>}
      {takenBy && <span>Taken by {takenBy}</span>}
    </div>
    {money && <dl className="order-glance-money">
      <div><dt>Bill total</dt><dd>{money(total)}</dd></div>
      <div><dt>Paid</dt><dd>{money(paid)}</dd></div>
      <div data-due={!cancelled && total > paid || undefined}><dt>Balance</dt><dd>{money(cancelled ? 0 : Math.max(0, total - paid))}</dd></div>
    </dl>}
    {money && total > 0 && <div className="order-glance-paid" role="progressbar" aria-label="Amount paid" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.min(100, Math.round(paid / total * 100))}><span style={{ width: `${Math.min(100, paid / total * 100)}%` }} /></div>}
    {!!jobs.length && <ul className="order-glance-jobs">{jobs.map(job => {
      const reached = Math.max(0, job.steps.indexOf(job.stage === 'Rework' ? 'QC' : job.stage))
      const due = dueStatus(job.dueDate, job.stage)
      return <li key={job.id}><button type="button" onClick={() => onJob?.(job)}>
        <span className="order-glance-thumb">{job.thumb ? <img src={job.thumb} alt="" onError={event => { event.currentTarget.style.display = 'none' }} /> : (job.type || '?').slice(0, 1)}</span>
        <span className="order-glance-job"><strong>{job.type || 'Garment'}{(job.quantity || 1) > 1 ? ` × ${job.quantity}` : ''}</strong>
          <span className="order-glance-stage">{job.stage}{job.stage === 'Rework' ? ' · back with tailor' : ''}</span>
          <span className="order-glance-steps" aria-hidden="true">{job.steps.map((name, index) => <i key={name} data-on={index <= reached || undefined} />)}</span></span>
        <span className="order-glance-due" data-tone={due.tone}>{due.label}</span>
      </button></li>
    })}</ul>}
  </section>
}
