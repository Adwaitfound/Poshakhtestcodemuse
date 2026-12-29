'use client'
// Exact approved Stores UI (poshakh-app-interactive-preview) with real data inserted.
// Structure/geometry copied from the prototype: subnav chips → Stores → seg Both/FC/Baner →
// lime stacked hero → store-card carousel + dots → Needs you → New Bill → Latest bills →
// Balance Pending swipe rows → Tailoring steps → Store inventory → Existing customers →
// Tailoring products & prices → Daily report.
import React, { useEffect, useMemo, useRef, useState } from 'react'
import { indiaDate, orderBusinessDate } from '@/lib/offline-order-dates'

type StoreKey = 'both' | 'fc' | 'br'
const fmt = (n: number) => '₹' + Math.round(n).toLocaleString('en-IN')
const total = (o: any) => Number(o.totalAmount ?? o.totalBill ?? 0) || 0
const balance = (o: any) => Number(o.balanceAmount ?? o.balanceDue ?? 0) || 0
const storeOf = (o: any): 'fc' | 'br' => (o.storeId === 'br' ? 'br' : 'fc')
const storeName = (s: 'fc' | 'br') => (s === 'fc' ? 'FC Road' : 'Baner')
function garmentLabel(o: any) {
  if (o.items?.length) return o.items.map((i: any) => i.itemName || i.name).filter(Boolean).join(' + ')
  if (o.garments?.length) return o.garments.map((g: any) => g.type).join(' + ')
  return o.garmentType || 'Custom order'
}

function useCountUp(value: number) {
  const [shown, setShown] = useState(value)
  const prev = useRef(value)
  useEffect(() => {
    const from = prev.current, to = value, t0 = performance.now()
    let raf = 0
    const tick = (t: number) => {
      const p = Math.min(1, (t - t0) / 650)
      setShown(from + (to - from) * (1 - Math.pow(1 - p, 3)))
      if (p < 1) raf = requestAnimationFrame(tick); else prev.current = to
    }
    raf = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(raf)
  }, [value])
  return shown
}

function Row({ a, b, v, tone, onClick }: { a: string; b?: string; v?: string; tone?: 'red' | 'green'; onClick?: () => void }) {
  const inner = (<><div className="px-row-main"><b>{a}</b>{b ? <small>{b}</small> : null}</div>{v ? <div className={`px-num ${tone || ''}`}>{v}</div> : null}</>)
  return onClick
    ? <button type="button" className="px-row px-row-btn" onClick={onClick}>{inner}</button>
    : <div className="px-row">{inner}</div>
}

function SwipeRow({ a, b, v, onCollect }: { a: string; b: string; v: string; onCollect: () => void }) {
  const [x, setX] = useState(0)
  const start = useRef<number | null>(null)
  return (
    <div className="px-swipewrap">
      <button type="button" className="px-swipeact" onClick={onCollect}>Collect ✓</button>
      <div className="px-swipe" style={{ transform: `translateX(${x}px)` }}
        onTouchStart={e => { start.current = e.touches[0].clientX }}
        onTouchMove={e => { if (start.current != null) setX(Math.max(-120, Math.min(0, e.touches[0].clientX - start.current))) }}
        onTouchEnd={() => setX(prev => (prev < -60 ? -110 : 0))}>
        <div className="px-row-main"><b>{a}</b><small>{b}</small></div>
        <div className="px-num red">{v}</div>
      </div>
    </div>
  )
}

export default function StoresHome({ allOrders, customers, prices, stockItems, currentStore, lockedStore, hideMoney, hideRevenue, subnav, onSelectStore, onGoTab, onOpenOrder, onNewBill }: {
  allOrders: any[]
  customers: any[]
  prices: Record<string, { basePrice: number; addons?: Record<string, number> }>
  stockItems: any[]
  currentStore: 'fc' | 'br'
  lockedStore?: 'fc' | 'br'
  hideMoney: boolean
  hideRevenue: boolean
  subnav: { id: string; label: string }[]
  onSelectStore: (s: 'fc' | 'br') => void
  onGoTab: (tab: string) => void
  onOpenOrder: (id: string, store: 'fc' | 'br') => void
  onNewBill: () => void
}) {
  const [sel, setSel] = useState<StoreKey>(lockedStore || 'both')
  useEffect(() => { if (lockedStore) setSel(lockedStore) }, [lockedStore])
  const today = indiaDate()
  const yesterday = indiaDate(new Date(Date.now() - 86400000))

  const data = useMemo(() => {
    const live = allOrders.filter(o => o.status !== 'Cancelled')
    const forSel = (s: StoreKey) => live.filter(o => s === 'both' || storeOf(o) === s)
    const day = (rows: any[], d: string) => rows.filter(o => orderBusinessDate(o) === d)
    const build = (s: StoreKey) => {
      const rows = forSel(s)
      const t = day(rows, today), y = day(rows, yesterday)
      const sales = t.reduce((sum, o) => sum + total(o), 0)
      const ySales = y.reduce((sum, o) => sum + total(o), 0)
      const active = rows.filter(o => !['Delivered', 'Cancelled'].includes(o.status))
      const pending = active.filter(o => balance(o) > 0).sort((a, b) => balance(b) - balance(a))
      const trials = active.filter(o => o.trialDate && indiaDate(new Date(o.trialDate)) === today)
      const stage = (names: string[]) => active.filter(o => names.includes(o.status)).length
      const names = new Map<string, number>()
      t.forEach(o => {
        ;(o.items || []).forEach((i: any) => { const n = i.itemName || i.name; if (n) names.set(n, (names.get(n) || 0) + (Number(i.qty) || 1)) })
        ;(o.garments || []).forEach((g: any) => { if (g.type) names.set(g.type, (names.get(g.type) || 0) + 1) })
      })
      const top = [...names.entries()].sort((a, b) => b[1] - a[1])[0]
      const hours = new Map<number, number>()
      t.forEach(o => { const d = new Date(o.createdAt || ''); if (Number.isFinite(d.getTime())) { const h = Number(new Intl.DateTimeFormat('en-IN', { timeZone: 'Asia/Kolkata', hour: 'numeric', hour12: false }).format(d)); hours.set(h, (hours.get(h) || 0) + total(o)) } })
      const peak = [...hours.entries()].sort((a, b) => b[1] - a[1])[0]
      return {
        rows, sales, bills: t.length, avg: t.length ? sales / t.length : 0,
        premium: t.filter(o => total(o) >= 25000).length,
        delta: ySales > 0 ? `${sales >= ySales ? '↗' : '↘'} ${Math.abs(Math.round(((sales - ySales) / ySales) * 100))}% vs yesterday` : (sales > 0 ? 'First sales today' : 'No sales yet today'),
        balanceTotal: pending.reduce((sum, o) => sum + balance(o), 0), pending,
        trials, ready: stage(['Ready']),
        tailor: [stage(['Cutting']), stage(['Stitching', 'Sent to tailor', 'Partly sent to tailor']), stage(['Trial']), stage(['Ready'])],
        latest: [...rows].sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || ''))).slice(0, 4),
        topSeller: top ? `${top[0]} × ${top[1]}` : '—',
        peak: peak ? `peak ${peak[0] % 12 || 12}${peak[0] >= 12 ? 'pm' : 'am'}` : 'no bills yet',
        collectedToday: t.reduce((sum, o) => sum + (Number(o.advancePaid ?? o.paidAmount ?? 0) || 0), 0),
      }
    }
    return { both: build('both'), fc: build('fc'), br: build('br') }
  }, [allOrders, today, yesterday])

  const d = data[sel]
  const shownSales = useCountUp(d.sales)
  const label = sel === 'both' ? 'Both' : storeName(sel)
  const pick = (s: StoreKey) => {
    setSel(s)
    if (s !== 'both') onSelectStore(s)
    if (typeof navigator !== 'undefined' && navigator.vibrate) navigator.vibrate(10)
  }
  const stockUnits = stockItems.reduce((sum, i) => sum + (Number(i.quantity ?? i.stockMeters) || 0), 0)
  const existing = useMemo(() => {
    const byCustomer = new Map<string, { name: string; phone: string; bills: number; balance: number }>()
    allOrders.forEach(o => {
      const key = o.customerId || o.customerPhone || o.customerName
      if (!key) return
      const row = byCustomer.get(key) || { name: o.customerName || 'Customer', phone: o.customerPhone || o.phone || '', bills: 0, balance: 0 }
      row.bills++; if (!['Delivered', 'Cancelled'].includes(o.status)) row.balance += balance(o)
      byCustomer.set(key, row)
    })
    return [...byCustomer.values()].sort((a, b) => b.bills - a.bills).slice(0, 5)
  }, [allOrders])
  const tailorPrices = Object.entries(prices || {}).filter(([, p]) => Number(p.basePrice) > 0).slice(0, 6)
  const exportDaily = () => {
    const rows = d.rows.filter(o => orderBusinessDate(o) === today)
    const csv = ['Bill,Customer,Store,Total,Balance,Status', ...rows.map(o => [o.orderNumber || o.id, `"${String(o.customerName || '').replace(/"/g, '""')}"`, storeName(storeOf(o)), total(o), balance(o), o.status || ''].join(','))].join('\n')
    const a = document.createElement('a')
    a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }))
    a.download = `poshakh-stores-${today}.csv`; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 1000)
  }

  return (
    <div className="px-stores">
      <div className="px-subnav" aria-label="Store sections">
        {subnav.map(t => <button key={t.id} type="button" className={t.id === 'dashboard' ? 'on' : ''} onClick={() => onGoTab(t.id)}>{t.label}</button>)}
      </div>
      <h1 className="px-h1">Stores</h1>
      <p className="px-sub">Switch Both / FC Road / Baner — every number, bill and balance below changes.</p>
      {!lockedStore && (
        <div className="px-seg" role="tablist" aria-label="Choose store view">
          {([['both', 'Both'], ['fc', 'FC Road'], ['br', 'Baner']] as [StoreKey, string][]).map(([k, l]) => (
            <button key={k} type="button" role="tab" aria-selected={sel === k} className={sel === k ? 'on' : ''} onClick={() => pick(k)}>{l}</button>
          ))}
        </div>
      )}
      <div className="px-card px-hero">
        <div className="px-label">Store Sales Today · {label}</div>
        <div className="px-big">{hideRevenue ? '•••' : fmt(shownSales)}</div>
        <span className="px-pill">{d.delta}{sel === 'br' ? ' · workshop day' : ''}</span>
        <div className="px-stats">
          <div><b>{d.bills}</b><span>Bills</span></div>
          <div><b>{hideRevenue ? '•••' : fmt(d.avg)}</b><span>Avg bill</span></div>
          <div><b>{d.premium}</b><span>Premium ₹25k+ bills</span></div>
        </div>
      </div>
      {!lockedStore && (
        <>
          <div className="px-carousel">
            {(['fc', 'br'] as const).map(s => {
              const sd = data[s]
              return (
                <button key={s} type="button" onClick={() => pick(s)} aria-pressed={sel === s}
                  className={`px-peek px-storecard ${sel === s ? 'sel open' : ''}`}>
                  <div className="px-label">{storeName(s)}{s === 'br' ? ' · Workshop' : ''}</div>
                  <div className="px-big px-big-sm">{hideRevenue ? '•••' : fmt(sd.sales)}</div>
                  <small>Top seller · {sd.topSeller} · Open · tap to view</small>
                  <div className="px-expand">
                    <div className="px-bar"><i style={{ width: `${data.both.sales ? Math.round((sd.sales / data.both.sales) * 100) : 0}%` }} /></div>
                    <small>{s === 'fc' ? `Hourly sales · ${sd.peak}` : `Cutting ${sd.tailor[0]} · Stitching ${sd.tailor[1]} · Ready ${sd.tailor[3]}`}</small>
                  </div>
                </button>
              )
            })}
          </div>
          <div className="px-dots" aria-hidden="true">{sel === 'br' ? '○ ●' : '● ○'}</div>
        </>
      )}
      <h3 className="px-h3">Needs you</h3>
      <div className="px-card">
        <Row a="Balance pending" b={`${label} · swipe rows below`} v={hideMoney ? '•••' : fmt(d.balanceTotal)} tone="red" />
        <Row a="Trials today" b={d.trials.length ? d.trials.map(o => o.customerName).filter(Boolean).slice(0, 3).join(' · ') : 'No trials today'} v={String(d.trials.length)} onClick={() => onGoTab('calendar')} />
        <Row a="Tailoring ready" b="WhatsApp notify" v={`${d.ready} jobs`} tone="green" onClick={() => onGoTab('orders')} />
      </div>
      <button type="button" className="px-cta lime" onClick={onNewBill}>+ New Bill — product + tailoring{sel !== 'both' ? ` · ${label}` : ` · ${storeName(currentStore)}`}</button>
      <h3 className="px-h3">Latest bills</h3>
      <div className="px-card">
        {d.latest.length ? d.latest.map(o => (
          <Row key={o.id} a={o.orderNumber || 'Bill'} b={`${o.customerName || 'Customer'} · ${garmentLabel(o)} · ${storeName(storeOf(o))}`}
            v={hideMoney ? '' : fmt(total(o))} onClick={() => onOpenOrder(o.id, storeOf(o))} />
        )) : <Row a="No bills yet" b="New bills will appear here" />}
      </div>
      <h3 className="px-h3">Balance Pending — swipe left</h3>
      {d.pending.length ? d.pending.slice(0, 6).map(o => (
        <SwipeRow key={o.id} a={o.customerName || 'Customer'} b={`${o.orderNumber || ''} · ${storeName(storeOf(o))} · ${o.status || ''}`}
          v={hideMoney ? '•••' : fmt(balance(o))} onCollect={() => onOpenOrder(o.id, storeOf(o))} />
      )) : <div className="px-card"><Row a="All collected" b="No balance pending" v="✓" tone="green" /></div>}
      <h3 className="px-h3">Tailoring</h3>
      <div className="px-card">
        {[['Cutting', d.tailor[0]], ['Stitching', d.tailor[1]], ['Finishing', d.tailor[2]], ['Ready', `${d.tailor[3]} trials`]].map(([name, count], i) => (
          <div key={name} className={`px-step ${i < 2 ? 'done' : ''}`}><i className="px-dot" /><div><b>{name}</b><span>{count}</span></div></div>
        ))}
      </div>
      <h3 className="px-h3">Store inventory</h3>
      <div className="px-card">
        <Row a={`${storeName(currentStore)} stock`} b="Fabrics, readymades & sarees in this store" v={`${stockItems.length} items`} onClick={() => onGoTab('fabrics')} />
        <Row a="Units in stock" b="Pieces + fabric metres" v={stockUnits ? Math.round(stockUnits).toLocaleString('en-IN') : '—'} onClick={() => onGoTab('fabrics')} />
        <Row a="Incoming transfers" b="Receive from other store" v="Open" onClick={() => onGoTab('fabrics')} />
      </div>
      <button type="button" className="px-cta lime" onClick={() => onGoTab('fabrics')}>Open store stock →</button>
      <h3 className="px-h3">Existing customers</h3>
      <div className="px-card">
        {existing.length ? existing.map(c => (
          <Row key={`${c.name}-${c.phone}`} a={c.name} b={`${c.bills} bills${c.phone ? ` · ${c.phone}` : ''}`}
            v={!hideMoney && c.balance > 0 ? fmt(c.balance) : ''} tone="red" onClick={() => onGoTab('customers')} />
        )) : <Row a={`${customers.length} customers`} b="Open customer directory" onClick={() => onGoTab('customers')} />}
      </div>
      <h3 className="px-h3">Tailoring products &amp; prices</h3>
      <div className="px-card">
        {tailorPrices.length ? tailorPrices.map(([name, p]) => (
          <Row key={name} a={name} b={p.addons && Object.keys(p.addons).length ? `Add-ons: ${Object.entries(p.addons).map(([k, v]) => `${k} ${fmt(Number(v))}`).join(' · ')}` : 'Stitching'}
            v={hideMoney ? '' : fmt(Number(p.basePrice))} onClick={() => onGoTab('prices')} />
        )) : <Row a="Price list" b="Open service prices" onClick={() => onGoTab('prices')} />}
      </div>
      <h3 className="px-h3">Daily report</h3>
      <div className="px-card">
        <Row a={`Today · ${label}`} b="Sales · collected · outstanding" v={hideMoney ? '' : `${fmt(d.sales)} · ${fmt(d.collectedToday)} · ${fmt(d.balanceTotal)}`} onClick={() => onGoTab('finance')} />
        <Row a="Send to WhatsApp" b="Daily report" v="Send" tone="green"
          onClick={() => window.open(`https://wa.me/?text=${encodeURIComponent(`Poshakh ${label} today: sales ${fmt(d.sales)}, ${d.bills} bills, balance pending ${fmt(d.balanceTotal)}, trials ${d.trials.length}, ready ${d.ready}.`)}`, '_blank')} />
        <Row a="Export CSV" b="Today's bills" v="Export" onClick={exportDaily} />
      </div>
    </div>
  )
}
