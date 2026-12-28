import { indiaDate, orderBusinessDate, orderCollections, type DatedOfflineOrder } from './offline-order-dates'

export type ReportSlot = 'morning' | 'evening'

export interface ReportOrder extends DatedOfflineOrder {
  orderNumber?: string
  customerName?: string
  customerPhone?: string
  phone?: string
  appIntakeKind?: string
  dueDate?: string
  trialDate?: string
  garments?: { tailoringStage?: string; dueDate?: string; trialDate?: string }[]
}

export const REPORT_LABELS = {
  overview: 'Overview',
  'due-today': 'Due today',
  overdue: 'Overdue',
  'trials-today': 'Trials today',
  'not-sent': 'Not sent to tailor',
  ready: 'Ready to collect',
  payments: 'Payments pending',
  'orders-today': 'Orders taken today',
}
export type ReportKind = keyof typeof REPORT_LABELS

export function isReportKind(value: unknown): value is ReportKind {
  return typeof value === 'string' && Object.prototype.hasOwnProperty.call(REPORT_LABELS, value)
}

const DONE = new Set(['Delivered', 'Cancelled'])
// Every open order is listed. Items older than this go in separate "older" sections
// so this week's work stays at the top instead of being buried under old records.
const RECENT_DAYS = 45
// One WhatsApp message per part keeps the wa.me link short enough for phones to open.
const PART_CHARS = 3000
const rupees = (value: number) => `₹${Math.round(value).toLocaleString('en-IN')}`
const day = (value: string) => new Date(`${value}T12:00:00+05:30`).toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short', year: '2-digit' })
const daysBetween = (from: string, to: string) => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86400000)

function amounts(order: ReportOrder) {
  const total = Number(order.totalBill ?? order.totalAmount ?? 0) || 0
  const paid = Number(order.advancePaid ?? order.paidAmount ?? 0) || 0
  return { total, pending: order.status === 'Cancelled' ? 0 : Math.max(0, Math.round((total - paid) * 100) / 100) }
}

function businessDate(order: ReportOrder) {
  try { return orderBusinessDate(order) } catch { return '' }
}

function who(order: ReportOrder) {
  const phone = String(order.customerPhone || order.phone || '').trim()
  return `${order.orderNumber || 'Order'} · ${order.customerName || 'Customer'}${phone ? ` · ${phone}` : ''}`
}

function owed(order: ReportOrder) {
  const { pending } = amounts(order)
  return pending > 0 ? ` · ${rupees(pending)} due` : ''
}

function openJobs(order: ReportOrder) {
  return (order.garments || []).filter(job => !['Delivered', 'Ready'].includes(job.tailoringStage ?? ''))
}

function jobDue(order: ReportOrder) {
  const dates = openJobs(order).map(job => job.dueDate || order.dueDate).filter(Boolean).sort()
  return dates[0] || (!order.garments?.length && !DONE.has(order.status ?? '') && order.status !== 'Ready' ? order.dueDate : undefined)
}

function section(title: string, lines: string[]) {
  return lines.length ? [`*${title} (${lines.length})*`, ...lines.map(line => `• ${line}`), ''] : []
}

export function storeReport(orders: ReportOrder[], slot: ReportSlot, now = new Date(), kind: ReportKind = 'overview') {
  const today = indiaDate(now)
  const recent = indiaDate(new Date(now.getTime() - RECENT_DAYS * 86400000))
  const live = orders.filter(order => order.status !== 'Cancelled' && order.appIntakeKind !== 'quote')
  const open = live.filter(order => !DONE.has(order.status ?? ''))

  const due = open.flatMap(order => {
    const date = jobDue(order)
    return date && date <= today ? [{ order, date }] : []
  })
  const dueToday = due.filter(entry => entry.date === today).map(({ order }) => `${who(order)}${owed(order)}`)
  const late = due.filter(entry => entry.date < today).sort((a, b) => b.date.localeCompare(a.date))
    .map(({ order, date }) => ({ date, line: `${who(order)} · due ${day(date)} (${daysBetween(date, today)}d late)${owed(order)}` }))
  const overdue = late.filter(entry => entry.date >= recent).map(entry => entry.line)
  const olderOverdue = late.filter(entry => entry.date < recent).map(entry => entry.line)

  const trials = open.filter(order => order.trialDate === today
    || order.garments?.some(job => job.trialDate === today)).map(order => `${who(order)}${owed(order)}`)

  const notSent = open.filter(order => businessDate(order) && businessDate(order) < today
    && order.garments?.some(job => ['Taken', 'Assigned'].includes(job.tailoringStage ?? '')))
    .sort((a, b) => businessDate(b).localeCompare(businessDate(a)))
    .map(order => `${who(order)} · taken ${day(businessDate(order))}`)

  const ready = live.filter(order => order.status === 'Ready' || (order.garments?.length
    && order.garments.every(job => ['Ready', 'Delivered'].includes(job.tailoringStage ?? ''))
    && order.garments.some(job => job.tailoringStage === 'Ready')))
    .map(order => `${who(order)}${owed(order)}`)

  const owing = live.map(order => ({ order, date: businessDate(order), ...amounts(order) })).filter(entry => entry.pending > 0)
    .sort((a, b) => b.pending - a.pending)
  const owingLine = (entry: (typeof owing)[number]) => `${who(entry.order)} · ${rupees(entry.pending)} of ${rupees(entry.total)}${entry.date ? ` · billed ${day(entry.date)}` : ''}`
  const recentOwing = owing.filter(entry => (entry.date || today) >= recent)
  const olderOwing = owing.filter(entry => !recentOwing.includes(entry))
  const sum = (list: typeof owing) => list.reduce((total, entry) => total + entry.pending, 0)
  const pendingAmount = sum(owing)

  const sections: [Exclude<ReportKind, 'overview'>, string[]][] = [
    ['due-today', section('Due today', dueToday)],
    ['overdue', section('Overdue', overdue)],
    ['trials-today', section('Trials today', trials)],
    ['not-sent', section('Not sent to tailor yet', notSent)],
    ['ready', section('Ready – not collected', ready)],
    ['payments', section(`Payments pending · ${rupees(sum(recentOwing))}`, recentOwing.map(owingLine))],
    ['overdue', section(`Overdue more than ${RECENT_DAYS} days – deliver or mark delivered`, olderOverdue)],
    ['payments', section(`Payments pending, billed more than ${RECENT_DAYS} days ago · ${rupees(sum(olderOwing))}`, olderOwing.map(owingLine))],
    ['payments', owing.length ? [`*Total pending: ${rupees(pendingAmount)} on ${owing.length} order${owing.length === 1 ? '' : 's'}*`, ''] : []],
  ]

  let todaySummary = ''
  if (kind === 'orders-today' || (kind === 'overview' && slot === 'evening')) {
    const taken = live.filter(order => businessDate(order) === today)
    const sales = taken.reduce((total, order) => total + amounts(order).total, 0)
    const collected = live.flatMap(order => orderCollections(order))
      .filter(receipt => receipt.receivedAt && indiaDate(new Date(receipt.receivedAt)) === today)
      .reduce((total, receipt) => total + (Number(receipt.amount) || 0), 0)
    todaySummary = `${taken.length} order${taken.length === 1 ? '' : 's'} · sales ${rupees(sales)} · collected ${rupees(collected)}`
    sections.unshift(['orders-today', [
      `*Today*: ${todaySummary}`,
      ...taken.map(order => `• ${who(order)} · ${rupees(amounts(order).total)}${owed(order)}`),
      '',
    ]])
  }
  const lines = sections.flatMap(([sectionKind, entries]) => kind === 'overview' || sectionKind === kind ? entries : [])
  return {
    text: lines.join('\n').trim() || (kind === 'overview' ? 'Nothing needs attention.' : 'No matching orders.'),
    todaySummary,
    highlights: { dueToday, trials },
    counts: {
      dueToday: dueToday.length, overdue: overdue.length, olderOverdue: olderOverdue.length, trials: trials.length,
      notSent: notSent.length, ready: ready.length, paymentsPending: recentOwing.length, olderPaymentsPending: olderOwing.length, pendingAmount,
    },
  }
}

// Splits at line breaks into WhatsApp-sized messages, repeating the store heading on continued parts.
export function splitReport(title: string, blocks: { heading: string; text: string }[], limit = PART_CHARS) {
  const parts: string[][] = []
  let current: string[] = []
  let size = 0
  const push = (line: string) => { current.push(line); size += line.length + 1 }
  for (const block of blocks) {
    const lines = [block.heading, ...block.text.split('\n'), '']
    lines.forEach((line, index) => {
      if (size + line.length + 1 > limit && current.some(entry => entry.trim())) {
        parts.push(current); current = []; size = 0
        if (index > 0) push(`${block.heading} _(contd.)_`)
      }
      push(line)
    })
  }
  if (current.some(entry => entry.trim())) parts.push(current)
  return parts.map((part, index) => [
    `*${title}*${parts.length > 1 ? ` (${index + 1}/${parts.length})` : ''}`, '', ...part,
  ].join('\n').trim())
}

export function dailyReport(stores: { id: string; label: string; orders: ReportOrder[] }[], slot: ReportSlot, now = new Date(), kind: ReportKind = 'overview') {
  const date = now.toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata', weekday: 'short', day: 'numeric', month: 'short' })
  const reports = stores.map(store => ({ store, report: storeReport(store.orders, slot, now, kind) }))
  const label = kind === 'overview' ? slot === 'morning' ? 'morning update' : 'day summary' : REPORT_LABELS[kind]
  const title = `Poshakh ${label} – ${date}`
  const blocks = reports.map(({ store, report }) => ({ heading: `━━ *${store.label}* ━━`, text: report.text }))
  const parts = splitReport(title, blocks)
  return {
    kind,
    title,
    text: [`*${title}*`, '', ...blocks.flatMap(block => [block.heading, block.text, ''])].join('\n').trim(),
    parts,
    stores: reports.map(({ store, report }) => ({
      id: store.id, label: store.label, counts: report.counts, highlights: report.highlights, todaySummary: report.todaySummary,
    })),
  }
}

type ReportResult = ReturnType<typeof dailyReport>
const HIGHLIGHT_LIMIT = 8

// One short WhatsApp message: headline numbers plus a link to the full list.
export function reportSummary(report: Pick<ReportResult, 'title' | 'kind' | 'stores'>, link: string) {
  const lines = [`*${report.title}*`, '']
  for (const store of report.stores) {
    const c = store.counts
    const pending = c.paymentsPending + c.olderPaymentsPending
    const headlines = {
      'due-today': `Due today: ${c.dueToday}`,
      'trials-today': `Trials today: ${c.trials}`,
      overdue: `Overdue: ${c.overdue}${c.olderOverdue ? ` (+${c.olderOverdue} older than ${RECENT_DAYS} days)` : ''}`,
      'not-sent': `Not sent to tailor: ${c.notSent}`,
      ready: `Ready to collect: ${c.ready}`,
      payments: `Payments pending: ${rupees(c.pendingAmount)} on ${pending} order${pending === 1 ? '' : 's'}`,
      'orders-today': `Today: ${store.todaySummary}`,
    }
    lines.push(`━━ *${store.label}* ━━`)
    if (report.kind !== 'overview') {
      lines.push(headlines[report.kind], '')
      continue
    }
    if (store.todaySummary) lines.push(headlines['orders-today'])
    lines.push(`${headlines['due-today']} · ${headlines['trials-today']}`, headlines.overdue,
      `${headlines['not-sent']} · ${headlines.ready}`, headlines.payments)
    for (const [title, list] of [['Due today', store.highlights.dueToday], ['Trials today', store.highlights.trials]] as const) {
      if (!list.length) continue
      lines.push(`_${title}:_`, ...list.slice(0, HIGHLIGHT_LIMIT).map(line => `• ${line}`))
      if (list.length > HIGHLIGHT_LIMIT) lines.push(`• …and ${list.length - HIGHLIGHT_LIMIT} more in the full list`)
    }
    lines.push('')
  }
  lines.push('📋 Full list (staff login needed):', link)
  return lines.join('\n').trim()
}
