'use client'

import { useState } from 'react'
import { Check, Scissors } from 'lucide-react'
import type { CustomerOrder } from '@/lib/customer-tailoring'
import MaterialPhoto from './MaterialPhoto'
import CheckoutHelp from './CheckoutHelp'
import type { CheckoutMaterial } from '@/lib/unified-checkout'

export default function PurchasedMaterialPicker({ orders, sourceOrderId, sourceLineId, onSelect, jobId, materials, onMaterialsChange }: {
  orders: CustomerOrder[]; sourceOrderId?: string; sourceLineId?: string; jobId: string
  onSelect: (orderId?: string, lineId?: string) => void
  materials?: CheckoutMaterial[]
  onMaterialsChange?: (materials: CheckoutMaterial[]) => void
}) {
  const [search, setSearch] = useState('')
  const term = search.trim().toLowerCase()
  const groups = orders.map(order => ({
    order, items: (order.items || []).filter(line => [order.orderNumber, line.itemName, line.size].some(value => String(value || '').toLowerCase().includes(term))),
  })).filter(group => group.items.length)
  return <section aria-label={`Purchased material ${jobId}`} className="space-y-3">
    <button type="button" aria-label={`Use customer's own material ${jobId}`} aria-pressed={materials ? !materials.length : !sourceOrderId} className={`material-own flex min-h-11 w-full items-center gap-3 rounded-xl border p-3 text-left ${(materials ? !materials.length : !sourceOrderId) ? 'border-violet-300 bg-violet-300 text-emerald-950' : 'border-emerald-700 bg-emerald-950 text-white'}`} onClick={() => { if (onMaterialsChange) onMaterialsChange([]); else onSelect() }}>
      <Scissors className="h-4 w-4 shrink-0" aria-hidden="true" /><strong className="flex-1 text-sm">Customer&apos;s own material</strong>{!sourceOrderId && <Check className="h-4 w-4" aria-hidden="true" />}
    </button>
    {!!orders.length && <input aria-label={`Search purchased material ${jobId}`} className="min-h-11 w-full rounded-full border border-emerald-600 bg-emerald-950 px-4 py-2 text-base text-white" placeholder="Search fabric or bill" value={search} onChange={event => setSearch(event.target.value)} />}
    <div className="space-y-4">
      {groups.map(({ order, items }) => <section key={order.id} aria-label={`Material from ${order.orderNumber}`} className="space-y-2">
        <h4 className="text-xs font-bold text-violet-200">{order.orderNumber}</h4>
        <div aria-label={`Swipe materials from ${order.orderNumber}`} tabIndex={0} className="material-carousel flex gap-3 overflow-x-auto overscroll-x-contain snap-x snap-mandatory pb-2">
          {items.map(line => {
            const selected = materials ? materials.some(material => material.sourceOrderId === order.id && material.sourceLineId === line.id) : sourceOrderId === order.id && sourceLineId === line.id
            return <button key={line.id} type="button" aria-label={`Select ${line.itemName || 'Purchased item'} from ${order.orderNumber}`} aria-pressed={selected} disabled={!!materials && !selected && materials.length >= 12} onClick={() => {
              if (onMaterialsChange && materials) onMaterialsChange(selected ? materials.filter(material => !(material.sourceOrderId === order.id && material.sourceLineId === line.id))
                : [...materials, { sourceOrderId: order.id, sourceLineId: line.id, usage: materials.length ? 'Additional fabric' : 'Main fabric',
                  sourceItemName: line.itemName || undefined, sourceImageUrl: line.imageUrl || line.fabricPhotoUrl, sourceOrderNumber: order.orderNumber }])
              else onSelect(order.id, line.id)
            }} className={`material-tile relative w-36 shrink-0 snap-start space-y-2 rounded-2xl border-2 p-2 text-left sm:w-44 ${selected ? 'border-violet-300 bg-emerald-900' : 'border-emerald-800 bg-emerald-950'}`}>
              <span className="block aspect-[4/3]"><MaterialPhoto src={line.imageUrl || line.fabricPhotoUrl} name={line.itemName || 'Purchased item'} /></span>
              {selected && <span className="absolute right-3 top-3 rounded-full bg-violet-300 p-1 text-emerald-950"><Check className="h-4 w-4" aria-label="Selected material" /></span>}
              <span className="block break-words text-sm font-bold text-white">{line.itemName || 'Purchased item'}</span>
              <span className="block text-xs text-emerald-100">{line.size && line.size !== 'quantity' ? `${line.size} · ` : ''}{line.qty} {line.unitType === 'fabric_roll' ? 'm' : 'pieces'}</span>
            </button>
          })}
        </div>
        {materials && onMaterialsChange && <div aria-label={`Selected fabrics ${jobId}`} className="space-y-3">{materials.map((material, index) => <article key={`${material.sourceOrderId}:${material.sourceLineId}`} className="rounded-xl border border-emerald-700 p-3">
          <div className="flex items-center gap-3"><div className="h-16 w-16 shrink-0"><MaterialPhoto src={material.sourceImageUrl} name={material.sourceItemName || 'Purchased fabric'} enlarge /></div><div className="min-w-0 text-xs"><strong>{material.sourceItemName || 'Purchased fabric'}</strong><p>{material.sourceOrderNumber}</p></div></div>
          <label className="mt-2 block text-xs">Use for<input aria-label={`Fabric usage ${jobId} ${index + 1}`} maxLength={120} value={material.usage} className="min-h-11 w-full rounded-lg border border-emerald-700 bg-emerald-950 p-2 text-white" onChange={event => onMaterialsChange(materials.map((value, position) => position === index ? { ...value, usage: event.target.value } : value))} /></label>
          <div className="mt-2 flex flex-wrap gap-2">{['Kurta', 'Trouser', 'Lining', 'Sleeves', 'Trim / add-on'].map(usage => <button key={usage} type="button" className="min-h-11 rounded-lg border border-emerald-800 px-2 text-xs text-lime-200" onClick={() => onMaterialsChange(materials.map((value, position) => position === index ? { ...value, usage } : value))}>{usage}</button>)}</div>
          <label className="mt-2 block text-xs">Length / quantity for this part (optional)<input aria-label={`Fabric part quantity ${jobId} ${index + 1}`} maxLength={60} value={material.quantity || ''} placeholder="e.g. 2.5 m" className="min-h-11 w-full rounded-lg border border-emerald-700 bg-emerald-950 p-2 text-white" onChange={event => onMaterialsChange(materials.map((value, position) => position === index ? { ...value, quantity: event.target.value } : value))} /></label>
        </article>)}</div>}
      </section>)}
    </div>
    <div className="flex items-center justify-between gap-2">
    <p className="text-xs text-emerald-200">{orders.length ? 'Previously purchased' : 'No purchases found'}</p>
    <CheckoutHelp label={`Material reference ${jobId}`}>Select several purchased fabrics and label each part, such as Kurta, Trouser or Trim / add-on. Tap a selected photo again to remove it. References and quantities are instructions only: no repeat product charge or stock deduction. Add any extra stitching charge under Charges. Customer-owned fabric/photos can be added alongside purchased fabrics.</CheckoutHelp>
    </div>
    {!!orders.length && !groups.length && <p className="text-xs text-amber-200">No purchases match. Try a different name or bill number.</p>}
  </section>
}
