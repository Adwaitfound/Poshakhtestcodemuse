'use client'

import { useRef, useState } from 'react'
import { X, ScanLine } from 'lucide-react'
import BarcodeScanner from './BarcodeScanner'
import PhysicalLabelsModal from './PhysicalLabelsModal'
import { createUuid } from '@/lib/create-uuid'
import { fabricTransferQuantities } from '@/lib/stock-transfer'

type TransferItem = {productId:string;alternateProductId?:string;locationType?:string;size?:string;quantity:number;fabric?:boolean}
const matchesItem = (unit: any, item: TransferItem) => (item.productId===unit.product_id || item.alternateProductId===unit.product_id)
  && (!item.locationType || item.locationType===unit.location_type)
  && (item.fabric ? ['fabric_roll','fabric_cut'].includes(unit.unit_type) : (item.size || 'quantity')===(unit.size || 'quantity'))

export default function StockTransferDialog({ destination, expectedItems, reason, onClose, onComplete }: {
  destination: {type:string;id?:string;name:string}
  expectedItems?: TransferItem[]
  reason: string
  onClose: () => void
  onComplete: () => void | Promise<void>
}) {
  const [units,setUnits] = useState<any[]>([])
  const [scanning,setScanning] = useState(false)
  const [busy,setBusy] = useState(false)
  const [error,setError] = useState('')
  const [labels,setLabels] = useState<any[]>([])
  const [completed,setCompleted] = useState(false)
  const requestRef = useRef<{signature:string;id:string}|null>(null)
  const fabricPlans = (expectedItems || []).filter(item=>item.fabric).map(item=>fabricTransferQuantities(units.filter(unit=>matchesItem(unit,item)),item.quantity))
  const plannedMetres: Record<string, number> = Object.assign({}, ...fabricPlans.flatMap(plan=>'quantities' in plan ? [plan.quantities] : []))
  const scan = async (barcode:string) => {
    const response = await fetch(`/api/barcode/lookup?barcode=${encodeURIComponent(barcode)}`,{credentials:'include',cache:'no-store'})
    const result = await response.json()
    const unit = result.kind==='physical_unit' ? result.unit : null
    if (!response.ok || !unit || !['available','back_room','on_rack'].includes(unit.status)) {
      setError(result.error || 'Scan an available physical unit')
      return false
    }
    if (units.some(existing=>existing.barcode===unit.barcode)) { setError('Already scanned'); return false }
    if (expectedItems?.length && !expectedItems.some(item=>matchesItem(unit,item))) {
      setError('This piece does not match the selected transfer item or size')
      return false
    }
    setUnits(previous=>previous.some(existing=>existing.barcode===unit.barcode) ? previous : [...previous,unit])
    setError('')
    return true
  }
  const confirm = async () => {
    const quantities:Record<string,number> = {}
    if (expectedItems?.length) {
      for (const item of expectedItems) {
        const matched = units.filter(unit=>matchesItem(unit,item))
        if (!item.fabric && matched.length!==item.quantity) { setError(`Scan ${item.quantity} pieces for ${item.size || 'one size'}`); return }
        if (item.fabric) {
          const plan = fabricTransferQuantities(matched,item.quantity)
          if ('error' in plan) { setError(plan.error); return }
          Object.assign(quantities,plan.quantities)
        }
      }
    }
    setBusy(true)
    setError('')
    const payload = {action:'send',barcodes:units.map(unit=>unit.barcode).sort(),quantities,locationType:destination.type,locationId:destination.id || null,reason:reason || 'Store replenishment'}
    const signature = JSON.stringify(payload)
    if (requestRef.current?.signature!==signature) requestRef.current={signature,id:createUuid()}
    try {
      const response = await fetch('/api/inventory/operations',{method:'POST',credentials:'include',headers:{'Content-Type':'application/json'},body:JSON.stringify({...payload,operationId:requestRef.current.id})})
      const result = await response.json()
      if (!response.ok) throw new Error(result.error || 'Transfer was not confirmed')
      setLabels(result.units.map((unit:any)=>({barcode:unit.barcode,itemName:unit.item_name,size:unit.size || undefined})))
      setCompleted(true)
      await onComplete()
    } catch (failure) { setError((failure as Error).message) }
    finally { setBusy(false) }
  }
  return (
    <div role="dialog" aria-modal="true" aria-label="Scan stock transfer" className="fixed inset-0 z-[90] overflow-y-auto bg-black/90 p-4">
      <div className="mx-auto max-w-lg space-y-4 rounded-lg border border-emerald-800 bg-gray-900 p-4">
        <div className="flex items-center justify-between gap-3"><h2 className="text-lg font-bold text-white">Transfer to {destination.name}</h2><button type="button" disabled={busy} aria-label="Close transfer" onClick={onClose} className="flex h-11 w-11 shrink-0 items-center justify-center text-emerald-200"><X className="h-5 w-5" /></button></div>
        {expectedItems?.some(item=>item.fabric) && <p className="text-sm text-emerald-200">Total fabric to send: {expectedItems.filter(item=>item.fabric).reduce((sum,item)=>sum+item.quantity,0)} m. Scan one roll or several pieces; fixed-length pieces transfer whole.</p>}
        {units.map(unit=><div key={unit.barcode} className="border-b border-emerald-900 py-2 text-sm text-emerald-200"><p className="font-bold text-white">{unit.item_name} · {unit.size || unit.current_quantity + ' ' + unit.unit_of_measure}</p><p className="break-all text-xs">{unit.barcode} · {unit.location_name || unit.location_type}</p>{plannedMetres[unit.barcode] !== undefined && <p className="text-xs text-lime-300">Send {plannedMetres[unit.barcode]} m · {Math.round((Number(unit.current_quantity)-plannedMetres[unit.barcode])*1000)/1000} m stays at source</p>}{!completed && <button type="button" disabled={busy} onClick={()=>setUnits(previous=>previous.filter(item=>item.barcode!==unit.barcode))} className="min-h-11 text-xs text-red-300">Remove</button>}</div>)}
        {error && <p role="alert" className="text-sm text-red-300">{error}</p>}
        {completed ? <p role="status" className="text-sm text-lime-300">Transfer sent. Destination must scan and confirm receipt.</p> : <><button type="button" disabled={busy} onClick={()=>setScanning(true)} className="flex min-h-12 w-full items-center justify-center gap-2 rounded-lg border border-emerald-700 text-sm font-bold text-emerald-200"><ScanLine className="h-4 w-4" />Scan transfer items</button><button type="button" disabled={busy || !units.length} onClick={()=>void confirm()} className="min-h-12 w-full rounded-lg bg-lime-400 text-sm font-bold text-emerald-950 disabled:opacity-50">{busy ? 'Sending...' : `Send ${units.length} scanned units`}</button></>}
      </div>
      {scanning && <BarcodeScanner visible onScanned={scan} onClose={()=>setScanning(false)} batchMode scannedCount={units.length} />}
      {labels.length>0 && <PhysicalLabelsModal labels={labels} onClose={()=>setLabels([])} />}
    </div>
  )
}