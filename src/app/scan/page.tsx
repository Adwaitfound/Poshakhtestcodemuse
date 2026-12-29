'use client'

import { useEffect, useRef, useState } from 'react'
import { useRouter } from 'next/navigation'
import { ArrowLeft, ScanLine, X, Trash2 } from 'lucide-react'
import ScanCapture from '@/components/ScanCapture'
import StockScanResult from '@/components/StockScanResult'
import ScanThumb from '@/components/ScanThumb'
import { createUuid } from '@/lib/create-uuid'
import { saveSaleHandoff } from '@/lib/scan-sale-handoff'
import { MASTER_OFFLINE_PAUSED, OFFLINE_MAINTENANCE_MESSAGE } from '@/lib/offline-maintenance'
import OfflineMaintenance from '@/components/OfflineMaintenance'
import { isScopedStoreAccount, teamOfflineStores } from '@/lib/team-access'

const PLACE_NAMES: Record<string,string> = {online:'Online Warehouse',fc:'Poshakh FC',br:'Poshakh BR',fba:'Amazon FBA'}
const placeName = (unit:any) => PLACE_NAMES[unit.location_type] || unit.location_name || unit.location_type

export default function UniversalScannerPage() {
  const router = useRouter()
  const [session,setSession] = useState<'loading'|'ready'|'unauthorized'>('loading')
  const [user,setUser] = useState<any>(null)
  const [result,setResult] = useState<any>(null)
  const [mode,setMode] = useState('inspect')
  const [location,setLocation] = useState('fc')
  const [queue,setQueue] = useState<any[]>([])
  const queuedRef = useRef(new Set<string>())
  const [busy,setBusy] = useState(false)
  const [error,setError] = useState('')
  const [message,setMessage] = useState('')
  const operationRef = useRef<{signature:string;id:string}|null>(null)

  useEffect(()=>{
    setLocation(localStorage.getItem('poshakh-offline-store')==='br' ? 'br' : 'fc')
    void fetch('/api/auth/session',{credentials:'include',cache:'no-store'}).then(response=>response.json()).then(value=>{
      setUser(value.user)
      const stores = teamOfflineStores(value.user)
      if (stores?.length === 1) setLocation(stores[0])
      setSession(value.ok ? 'ready' : 'unauthorized')
    }).catch(()=>setSession('unauthorized'))
  },[])

  const scan = async (barcode:string) => {
    if (busy) return false
    setError('')
    setMessage('')
    const response = await fetch(`/api/barcode/lookup?barcode=${encodeURIComponent(barcode)}`,{credentials:'include',cache:'no-store'})
    const value = await response.json()
    if (!response.ok) {setError(value.error || 'Barcode lookup unavailable');return false}
    if (mode==='inspect') {setResult(value);return true}
    const unit = value.kind==='physical_unit' ? value.unit : null
    if (!unit) {setError('Scan a physical piece or roll label for this batch');return false}
    if (!['online','fc','br','fba'].includes(unit.location_type)) {setError('This stock location is archived and cannot be changed');return false}
    const unitPlace = placeName(unit)
    if (mode==='receive') {
      if (unit.status!=='in_transit') {setError(unit.status==='available' || unit.status==='back_room' || unit.status==='on_rack' ? `Already at ${unitPlace}. Nothing to receive. To move it, use Send first.` : `Not incoming stock: ${unit.status}`);return false}
      if (user?.role==='fc' && !['fc','br'].includes(unit.location_type)) {setError(`This piece is going to ${unitPlace}, not Poshakh FC/BR`);return false}
    }
    if (mode==='send') {
      if (unit.status==='in_transit') {setError(`Already on its way to ${unitPlace}. Receive it there.`);return false}
      if (!['available','back_room','on_rack'].includes(unit.status)) {setError(`Cannot send: ${unit.status}`);return false}
      if (unit.location_type===location) {setError(`Already at ${unitPlace}`);return false}
      if (user?.role==='fc' && !['fc','br'].includes(unit.location_type)) {setError(`This piece is at ${unitPlace}. Only an admin can send it from there.`);return false}
    }
    const sharedOnlineSale = mode==='sell' && (location==='fc' || location==='br') && unit.location_type==='online' && Boolean(unit.metadata?.sharedReadymade)
    if (mode==='sell' && !sharedOnlineSale && unit.location_type!==location) {setError(`This piece is at ${unitPlace}. Send it to ${location.toUpperCase()} and receive it there first.`);return false}
    if (mode==='sell' && (!['fc','br'].includes(location) || !['available','back_room','on_rack'].includes(unit.status))) {setError(`Cannot add to sale: ${unit.status}`);return false}
    if (queuedRef.current.has(unit.barcode)) {setError('Already accepted in this batch');return false}
    if (queue.length>=500) {setError('Confirm this 500-unit batch before scanning more');return false}
    queuedRef.current.add(unit.barcode)
    setQueue(previous=>[...previous,unit])
    setMessage(`Accepted: ${unit.item_name}`)
    return true
  }

  const confirm = async () => {
    if (!queue.length || busy) return
    if (mode==='sell') {
      if (MASTER_OFFLINE_PAUSED) { setError(OFFLINE_MAINTENANCE_MESSAGE); return }
      saveSaleHandoff(localStorage,location as 'fc'|'br',queue.map(unit=>unit.barcode))
      localStorage.setItem('poshakh-store-mode','poshakhfc')
      localStorage.setItem('poshakh-offline-store',location)
      router.replace('/')
      return
    }
    setBusy(true)
    setError('')
    const sending = mode==='send'
    // Receive leaves location empty so each piece lands at the destination it was sent to.
    const payload = sending
      ? {action:'send',barcodes:queue.map(unit=>unit.barcode).sort(),locationType:location,locationId:null,reason:`Transfer to ${location.toUpperCase()}`}
      : {action:'receive',barcodes:queue.map(unit=>unit.barcode).sort(),locationType:null,locationId:null}
    const signature = JSON.stringify(payload)
    if (operationRef.current?.signature!==signature) operationRef.current={signature,id:createUuid()}
    try {
      const response = await fetch('/api/inventory/operations',{method:'POST',credentials:'include',headers:{'Content-Type':'application/json'},body:JSON.stringify({...payload,operationId:operationRef.current.id})})
      const value = await response.json()
      if (!response.ok) throw new Error(value.error || (sending ? 'Transfer was not sent' : 'Receipt was not confirmed'))
      setMessage(sending ? `${value.units.length} units sent to ${location.toUpperCase()}. They show as in transit until received there.` : `${value.units.length} units received and added to stock.`)
      setQueue([])
      queuedRef.current.clear()
      operationRef.current=null
    } catch (failure) {setError((failure as Error).message)}
    finally {setBusy(false)}
  }

  const locations = user?.role==='fc' ? teamOfflineStores(user) || ['fc','br'] : ['online','fc','br','fba']
  if (MASTER_OFFLINE_PAUSED && user?.role === 'fc') return <OfflineMaintenance />
  return (
    <main className="px-scan min-h-screen px-4 pb-8 pt-[max(1rem,env(safe-area-inset-top))]">
      <div className="px-scan-wrap mx-auto space-y-5">
        <header className="px-scan-head flex items-center justify-between gap-3 pb-4"><div><p className="px-scan-eyebrow">Poshakh</p><h1 className="px-scan-title">Universal Scanner</h1><p className="px-scan-sub">Check stock · Send · Receive · Sell — same actions as the real /scan page.</p></div><a href="/" title="Main app" aria-label="Main app" className="px-scan-back flex h-11 w-11 items-center justify-center"><ArrowLeft className="h-5 w-5" /></a></header>
        {session==='loading' && <p role="status" className="text-sm text-emerald-200">Checking session...</p>}
        {session==='unauthorized' && <a href="/" className="block min-h-12 rounded-lg bg-lime-400 p-4 text-center font-bold text-emerald-950">Log in to Poshakh</a>}
        {session==='ready' && !result && <>
          <div role="group" aria-label="Scanner mode" className="px-scan-seg flex gap-2">{[['inspect','Check stock'],['send','Send'],['receive','Receive'],['sell','Sell']].filter(([value])=>(value!=='sell' || !MASTER_OFFLINE_PAUSED && ['admin','owner','fc'].includes(user?.role)) && (value!=='send' || ['admin','owner','fc'].includes(user?.role))).map(([value,label])=><button key={value} type="button" disabled={busy || queue.length>0} aria-pressed={mode===value} onClick={()=>{setMode(value);setError('');setMessage('')}} className={`px-scan-mode min-h-11 flex-1 px-2 text-sm font-bold disabled:opacity-50 ${mode===value ? 'px-scan-mode-on' : ''}`}>{label}</button>)}</div>
          {mode==='send' && <p className="text-sm text-emerald-200">Pick where the stock is going, scan each piece, then confirm. The receiving store scans them again in <b>Receive</b>.</p>}
          {mode==='receive' && <p className="text-sm text-emerald-200">Scan pieces that were sent to you. Each piece is added to the store it was sent to.</p>}
          {(mode==='send' || mode==='sell') && <div className="flex flex-wrap gap-2"><select aria-label={mode==='send' ? 'Send to' : 'Batch location'} disabled={busy || queue.length>0} value={location} onChange={event=>setLocation(event.target.value)} className="min-h-12 min-w-0 flex-1 rounded-lg border border-emerald-700 bg-gray-950 px-3 text-white">{(mode==='send' && !isScopedStoreAccount(user) ? ['online','fc','br','fba'] : locations).filter(store=>mode!=='sell' || ['fc','br'].includes(store)).map(store=><option key={store} value={store}>{mode==='send' ? `Send to ${PLACE_NAMES[store]}` : store.toUpperCase()}</option>)}</select></div>}
          <div className="px-scanbox-wrap"><div className="px-scanline" aria-hidden="true" /><ScanCapture onScanned={scan} disabled={busy} /></div>
          {queue.length>0 && <section className="space-y-3 border-t border-emerald-800 pt-4"><h2 className="font-bold text-white">{queue.length} accepted units</h2>{queue.map(unit=><div key={unit.barcode} className="flex items-center justify-between gap-3 border-b border-emerald-900 py-2"><div className="flex min-w-0 items-center gap-3 text-sm text-emerald-200"><ScanThumb src={unit.imageUrl} alt={unit.item_name || ''} /><div className="min-w-0"><p className="font-bold text-white">{unit.item_name} · {unit.size || 'Roll'}</p><p className="text-xs text-lime-300">{mode==='send' ? `${placeName(unit)} → ${PLACE_NAMES[location]}` : mode==='receive' ? `Arriving at ${placeName(unit)}` : placeName(unit)}</p><p className="break-all text-xs">{unit.barcode}</p></div></div><button type="button" disabled={busy} title="Remove from batch" aria-label={`Remove ${unit.barcode}`} onClick={()=>{queuedRef.current.delete(unit.barcode);setQueue(previous=>previous.filter(existing=>existing.barcode!==unit.barcode))}} className="flex h-11 w-11 shrink-0 items-center justify-center text-red-300"><Trash2 className="h-4 w-4" /></button></div>)}<button type="button" disabled={busy} onClick={()=>void confirm()} className="min-h-12 w-full rounded-lg bg-lime-400 font-bold text-emerald-950 disabled:opacity-50">{busy ? 'Confirming...' : mode==='sell' ? 'Continue to checkout' : mode==='send' ? `Send ${queue.length} to ${PLACE_NAMES[location]}` : 'Confirm batch received'}</button></section>}
        </>}
        {error && <p role="alert" className="rounded-lg border border-red-800 p-3 text-sm text-red-200">{error}</p>}{message && <p role="status" className="text-sm text-lime-300">{message}</p>}
        {result?.kind==='physical_unit' && <StockScanResult unit={result.unit} productId={result.unit.product_id || ''} events={result.events || []} onClose={()=>setResult(null)} />}
        {['product','location_item'].includes(result?.kind) && <StockScanResult productId={result.item.id} productImage={result.item.imageUrl} onClose={()=>setResult(null)} />}
        {result?.kind==='order' && <section className="space-y-3 border-t border-emerald-800 pt-4"><div className="flex items-center justify-between"><h2 className="font-bold text-white">Order {result.order.orderNumber}</h2><button type="button" aria-label="Scan next barcode" onClick={()=>setResult(null)} className="flex h-11 w-11 items-center justify-center text-emerald-200"><X className="h-5 w-5" /></button></div><p className="text-sm text-emerald-200">{result.order.customerName} · {result.order.platform} · {result.order.status}</p><a href="/?tab=orders" className="block py-3 font-bold text-lime-300">Open Orders</a></section>}
      </div>
    </main>
  )
}