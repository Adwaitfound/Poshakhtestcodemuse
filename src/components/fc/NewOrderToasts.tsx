'use client'

import React, { useEffect, useState } from 'react'
import { billMoney, quoteEstimateLedger, type MarketBill } from '@/lib/order-currency'
import { playCashSound, unlockOrderSound } from '@/lib/new-order-alerts'

export type OrderAlert = MarketBill & {
  id: string; orderNumber?: string; customerName?: string; storeId?: string; source?: string
  totalBill?: number; totalAmount?: number; quoteEstimate?: number; appIntakeKind?: string; billKindForDisplay?: string
}

export const alertTitle = (order: OrderAlert) => `${order.appMarket === 'GB' ? '🇬🇧 ' : ''}New ${order.source === 'customer-app' ? order.appIntakeKind === 'quote' ? 'app quote request' : 'app order' : 'order'}`

export function alertBody(order: OrderAlert, showMoney: boolean) {
  const total = Number(order.totalBill ?? order.totalAmount ?? 0)
  const estimate = quoteEstimateLedger(order, Number(order.quoteEstimate || 0))
  return [order.orderNumber, order.customerName, order.storeId === 'br' ? 'Poshakh BR' : 'Poshakh FC',
    showMoney && total > 0 ? billMoney(order)(total) : showMoney && estimate > 0 ? `est. ${billMoney(order)(estimate)}` : ''].filter(Boolean).join(' · ')
}

export function OrderAlertControls({ onSoundReady }: { onSoundReady: () => void }) {
  const [message, setMessage] = useState('')
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    const unlock = () => {
      void unlockOrderSound().catch(error => console.error('Could not enable order alert sound:', error))
    }
    window.addEventListener('pointerdown', unlock, { once: true })
    window.addEventListener('keydown', unlock, { once: true })
    return () => { window.removeEventListener('pointerdown', unlock); window.removeEventListener('keydown', unlock) }
  }, [])
  const test = async () => {
    setBusy(true)
    setMessage('')
    try {
      const sound = unlockOrderSound()
      const permission = 'Notification' in window
        ? Notification.permission === 'default' ? Notification.requestPermission() : Promise.resolve(Notification.permission)
        : Promise.resolve('unsupported')
      const [ready, notification] = await Promise.all([sound, permission])
      const played = ready && playCashSound()
      if (played) onSoundReady()
      setMessage(`${played ? 'Test sound played; check your device volume if you did not hear it.' : 'Sound is blocked or unavailable; check browser and device sound settings.'} ${notification === 'granted' ? 'Browser notifications enabled.' : notification === 'denied' ? 'Notifications blocked; allow them in browser site settings.' : notification === 'unsupported' ? 'Browser notifications are unavailable on this device.' : 'Notifications not enabled; allow them when prompted.'}`)
    } catch (error) {
      console.error('Could not test order alerts:', error)
      setMessage('Could not test order alerts. Check browser sound and notification settings and try again.')
    } finally {
      setBusy(false)
    }
  }
  return <div className="px-test-alerts-wrap">
    <button type="button" disabled={busy} onClick={() => void test()} aria-label="Test alerts" title="Test alerts" className="px-test-alerts disabled:opacity-50"><span aria-hidden="true">🔔</span><span className="px-test-alerts-label">Test alerts</span></button>
    {message && <span role="status" className="px-test-alerts-msg">{message}</span>}
  </div>
}

/** Shopify-style new order toasts; tap to open. */
export default function NewOrderToasts({ alerts, showMoney, onOpen, onDismiss }: { alerts: OrderAlert[]; showMoney: boolean; onOpen: (order: OrderAlert) => void; onDismiss: (id: string) => void }) {
  useEffect(() => {
    if (!alerts.length) return
    const timers = alerts.map(alert => window.setTimeout(() => onDismiss(alert.id), 60_000))
    return () => timers.forEach(timer => window.clearTimeout(timer))
  }, [alerts, onDismiss])
  if (!alerts.length) return null
  return <div aria-live="assertive" className="pointer-events-none fixed right-3 top-3 z-[70] flex w-[min(92vw,22rem)] flex-col gap-2">
    {alerts.map(order => <div key={order.id} className={`pointer-events-auto flex items-stretch overflow-hidden rounded-2xl border shadow-2xl ${order.appMarket === 'GB' ? 'border-fuchsia-300 bg-fuchsia-950' : order.source === 'customer-app' ? 'border-sky-300 bg-sky-950' : 'border-lime-300 bg-emerald-950'}`}>
      <button type="button" className="min-h-14 flex-1 p-3 text-left" onClick={() => onOpen(order)}>
        <span className="block text-sm font-black text-white">💰 {alertTitle(order)}</span>
        <span className="mt-1 block break-words text-xs text-emerald-100">{alertBody(order, showMoney)}</span>
        <span className="mt-1 block text-xs font-bold text-lime-200">Open order →</span>
      </button>
      <button type="button" aria-label="Dismiss new order alert" className="min-w-11 border-l border-white/10 px-3 text-lg text-white/70" onClick={() => onDismiss(order.id)}>×</button>
    </div>)}
  </div>
}
