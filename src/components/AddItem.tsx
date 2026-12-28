/* eslint-disable @typescript-eslint/no-unused-vars */
'use client'
import ProductCategorySelect from './ProductCategorySelect'
import { categoryStockType } from '@/lib/product-categories'

import { useState, useRef } from 'react'
import { supabase } from '@/lib/supabase'
import { STOCK_BREAKDOWN_TEMPLATE, SIZE_ORDER, generatePlaceholderImage, parsePrice, calculateActualCost, uploadImage } from '@/lib/utils'
import { generateSKU } from '@/lib/skuBarcode'
import { logInventoryAdded } from '@/lib/notificationLogger'
import PhysicalLabelsModal, { type PhysicalLabel } from '@/components/PhysicalLabelsModal'
import { requireBarcodeSchema } from '@/lib/barcode-identity'
import { createUuid } from '@/lib/create-uuid'
import InvoicePicker, { invoicePayload } from '@/components/InvoicePicker'

interface Vendor {
  id: string
  name?: string
  phone?: string
}

interface UserProfile {
  name?: string
  role?: string
  email?: string
}

interface AddItemProps {
  onSuccess?: () => void
  onDataChanged?: () => Promise<void>
  userProfile?: UserProfile
  vendors?: Vendor[]
  hideCosts?: boolean
}

interface NewItemState {
  name: string
  websiteProductName: string
  totalLength: string
  unit: string
  lengthRequiredPerOutfit: string
  costPerMeter: string
  parentFabricId: string
  stockBreakdown: Record<string, number>
  location: string
  stitchingCost: string
  sellingPrice: string
  vendorId: string
  purchaseDate: string
  invoiceNumber: string
  transportCost: string
  otherCosts: string
  sku: string
  quantity: string
  costPrice: string
  color: string
  sareeLength: string
}

const BLANK_ITEM: NewItemState = {
  name: '', websiteProductName: '', totalLength: '', unit: 'meters',
  lengthRequiredPerOutfit: '', costPerMeter: '', parentFabricId: '',
  stockBreakdown: { ...STOCK_BREAKDOWN_TEMPLATE }, location: '',
  stitchingCost: '', sellingPrice: '', vendorId: '', purchaseDate: '',
  invoiceNumber: '', transportCost: '', otherCosts: '', sku: '',
  quantity: '', costPrice: '', color: '', sareeLength: '',
}

export default function AddItem({ onSuccess, onDataChanged, userProfile, vendors = [], hideCosts = false }: AddItemProps) {
  const [category, setCategory] = useState('Fabric')
  const [addItemType, setAddItemType] = useState<'fabric' | 'outfit' | 'shirt' | 'saree' | 'jewellery'>('fabric')
  const [newItem, setNewItem] = useState<NewItemState>({ ...BLANK_ITEM })
  const [newImageFile, setNewImageFile] = useState<File | null>(null)
  const [isUploading, setIsUploading] = useState(false)
  const [error, setError] = useState('')
  const [physicalLabels, setPhysicalLabels] = useState<PhysicalLabel[]>([])
  const [invoiceId, setInvoiceId] = useState('')
  const [unitCost, setUnitCost] = useState('')
  const pendingRef=useRef<{signature:string;itemId:string;operationId:string}|null>(null)

  const handleAddItem = async (e: React.FormEvent) => {
    e.preventDefault()

    if (!newItem.name.trim()) {
      setError('Item name is required')
      return
    }

    if (addItemType === 'fabric') {
      if (!newItem.totalLength || parsePrice(newItem.totalLength) <= 0) {
        setError('Total length must be greater than 0')
        return
      }
      if (!newItem.lengthRequiredPerOutfit || parsePrice(newItem.lengthRequiredPerOutfit) <= 0) {
        setError('Length per outfit must be greater than 0')
        return
      }
      if (!hideCosts && (!newItem.costPerMeter || parsePrice(newItem.costPerMeter) <= 0)) {
        setError('Cost per meter must be greater than 0')
        return
      }
      if (!newItem.sellingPrice || parsePrice(newItem.sellingPrice) <= 0) {
        setError('Selling price per meter must be greater than 0')
        return
      }
    } else if (addItemType === 'outfit' || addItemType === 'shirt') {
      if (!newItem.sellingPrice || parsePrice(newItem.sellingPrice) <= 0) {
        setError('Selling price must be greater than 0')
        return
      }
    } else if (addItemType === 'jewellery') {
      if (!newItem.quantity || parseInt(newItem.quantity) <= 0) {
        setError('Quantity must be greater than 0')
        return
      }
      if (!newItem.sellingPrice || parsePrice(newItem.sellingPrice) <= 0) {
        setError('Selling price must be greater than 0')
        return
      }
    } else if (addItemType === 'saree') {
      if (!newItem.sellingPrice || parsePrice(newItem.sellingPrice) <= 0) {
        setError('Selling price must be greater than 0')
        return
      }
    }

    setIsUploading(true)
    setError('')
    const plannedVariants=addItemType==='jewellery' ? {quantity:Number(newItem.quantity)} : Object.fromEntries(Object.entries(newItem.stockBreakdown).filter(([,count])=>Number(count)>0))
    const plannedQuantity=addItemType==='fabric' ? parsePrice(newItem.totalLength) : Object.values(plannedVariants).reduce((total,count)=>total+Number(count),0)
    const fallbackCost=addItemType==='fabric' ? newItem.costPerMeter : addItemType==='jewellery' ? newItem.costPrice : ''
    const purchase=hideCosts ? { payload: {}, error: undefined } : invoicePayload(invoiceId, unitCost.trim() || String(fallbackCost || ''))
    if(plannedQuantity>0 && purchase.error) { setError(purchase.error); setIsUploading(false); return }
    try {
      await requireBarcodeSchema()
      let imgUrl = generatePlaceholderImage(newItem.name, addItemType === 'fabric' ? '2e7d32' : addItemType === 'jewellery' ? 'b45309' : addItemType === 'saree' ? '6d28d9' : '7c3aed')
      if (newImageFile) {
        imgUrl = await uploadImage(supabase, newImageFile)
      }

      const sku = newItem.sku || generateSKU({ name: newItem.name, type: addItemType })

      const docData: Record<string, unknown> = {
        ...newItem,
        type: addItemType,
        image_url: imgUrl,
        sku,
        created_at: new Date().toISOString(),
      }

      if (addItemType === 'fabric') {
        docData.current_length = parsePrice(newItem.totalLength)
        docData.length_required_per_outfit = parsePrice(newItem.lengthRequiredPerOutfit)
        docData.cost_per_meter = parsePrice(newItem.costPerMeter)
        docData.total_length = parsePrice(newItem.totalLength)
        docData.current_order_status = 'None'

        if (newItem.vendorId) {
          const vendor = vendors.find(v => v.id === newItem.vendorId)
          if (vendor) {
            docData.vendor_id = newItem.vendorId
            docData.vendor_name = vendor.name || ''
          }
        }
        if (newItem.purchaseDate) docData.purchase_date = newItem.purchaseDate
        if (newItem.invoiceNumber) docData.invoice_number = newItem.invoiceNumber
        if (newItem.transportCost) docData.transport_cost = parsePrice(newItem.transportCost)
        if (newItem.otherCosts) docData.other_costs = parsePrice(newItem.otherCosts)
        docData.actual_cost_per_meter = calculateActualCost(
          newItem.costPerMeter, newItem.transportCost, newItem.otherCosts, newItem.totalLength
        )
      }

      if (addItemType === 'outfit' || addItemType === 'shirt') {
        docData.stitching_cost = parsePrice(newItem.stitchingCost)
        docData.selling_price = parsePrice(newItem.sellingPrice)
        docData.length_required_per_outfit = parsePrice(newItem.lengthRequiredPerOutfit)
        docData.stock_breakdown = newItem.stockBreakdown
      }

      if (addItemType === 'saree') {
        docData.selling_price = parsePrice(newItem.sellingPrice)
        docData.saree_length = parsePrice(newItem.sareeLength)
        docData.stock_breakdown = newItem.stockBreakdown
      }

      if (addItemType === 'jewellery') {
        docData.quantity = parseInt(newItem.quantity) || 0
        docData.cost_price = parsePrice(newItem.costPrice)
        docData.color = newItem.color || ''
      }

      // Remove camelCase fields Supabase doesn't know
      delete docData.totalLength; delete docData.lengthRequiredPerOutfit; delete docData.costPerMeter
      delete docData.stitchingCost; delete docData.sellingPrice; delete docData.vendorId
      delete docData.purchaseDate; delete docData.invoiceNumber; delete docData.transportCost
      delete docData.otherCosts; delete docData.parentFabricId; delete docData.stockBreakdown
      delete docData.websiteProductName

      const signature=JSON.stringify({type:addItemType,productCategory:category,item:newItem})
      if(pendingRef.current?.signature!==signature)pendingRef.current={signature,itemId:createUuid(),operationId:createUuid()}
      const createdItemId = pendingRef.current.itemId
      const { error: insertError } = await supabase.from('fabrics').insert([{
        id: createdItemId,
        name: newItem.name,
        websiteProductName: newItem.websiteProductName || null,
        type: addItemType,
        productCategory: category,
        location: newItem.location || null,
        imageUrl: imgUrl,
        sku,
        ...(addItemType === 'fabric' && {
          currentLength: 0,
          lengthRequiredPerOutfit: parsePrice(newItem.lengthRequiredPerOutfit),
          costPerMeter: parsePrice(newItem.costPerMeter),
          sellingPrice: parsePrice(newItem.sellingPrice),
          totalLength: parsePrice(newItem.totalLength),
          unit: newItem.unit || 'meters',
          currentOrderStatus: 'None',
          vendorId: newItem.vendorId || null,
          vendorName: vendors.find(v => v.id === newItem.vendorId)?.name || null,
          purchaseDate: newItem.purchaseDate || null,
          invoiceNumber: newItem.invoiceNumber || null,
          transportCost: newItem.transportCost ? parsePrice(newItem.transportCost) : null,
          otherCosts: newItem.otherCosts ? parsePrice(newItem.otherCosts) : null,
          actualCostPerMeter: calculateActualCost(
            newItem.costPerMeter, newItem.transportCost, newItem.otherCosts, newItem.totalLength
          ),
        }),
        ...((addItemType === 'outfit' || addItemType === 'shirt') && {
          stitchingCost: parsePrice(newItem.stitchingCost),
          sellingPrice: parsePrice(newItem.sellingPrice),
          lengthRequiredPerOutfit: parsePrice(newItem.lengthRequiredPerOutfit),
          stockBreakdown: {},
        }),
        ...(addItemType === 'saree' && {
          sellingPrice: parsePrice(newItem.sellingPrice),
          currentLength: parsePrice(newItem.sareeLength) || null,  // saree length stored as currentLength
          stockBreakdown: {},
        }),
        ...(addItemType === 'jewellery' && {
          // quantity stored in stockBreakdown so getOutfitTotal() works for stock display
          stockBreakdown: { quantity: 0 },
          costPerMeter: parsePrice(newItem.costPrice) || null,      // cost per piece stored as costPerMeter
          notes: newItem.color || null,                              // color stored in notes
          sellingPrice: parsePrice(newItem.sellingPrice) || null,
        }),
        createdAt: new Date().toISOString(),
      }])

      if (insertError && insertError.code!=='23505') throw insertError

      const variants=addItemType==='jewellery' ? {quantity:Number(newItem.quantity)} : Object.fromEntries(Object.entries(newItem.stockBreakdown).filter(([,count])=>Number(count)>0))
      const quantity=addItemType==='fabric' ? parsePrice(newItem.totalLength) : Object.values(variants).reduce((total,count)=>total+Number(count),0)
      let hasReceiptLabels = false
      if(quantity>0) {
        const response=await fetch('/api/inventory/operations',{method:'POST',credentials:'include',headers:{'Content-Type':'application/json'},body:JSON.stringify({action:'add',operationId:pendingRef.current.operationId,productId:createdItemId,locationType:'online',quantity,...(addItemType==='fabric' ? {} : {variants}),reference:invoiceId && invoiceId!=='none' ? null : `Opening stock ${createdItemId}`,...purchase.payload})})
        const result=await response.json()
        if(!response.ok)throw new Error(result.error || 'Opening stock was not recorded')
        if(result.pending) window.alert(result.message || 'Opening stock was sent to the admin for approval.')
        else {
          const receivedLabels: PhysicalLabel[] = result.units.map((unit:any)=>({barcode:unit.barcode,itemName:unit.item_name,size:unit.size || undefined,sku}))
          hasReceiptLabels = receivedLabels.length > 0
          setPhysicalLabels(receivedLabels)
        }
      }
      pendingRef.current=null

      await logInventoryAdded(newItem.name, addItemType as string, userProfile?.name || 'Unknown')

      setNewItem({ ...BLANK_ITEM })
      setUnitCost('')
      setNewImageFile(null)
      if (onDataChanged) await onDataChanged()
      if (!hasReceiptLabels && onSuccess) onSuccess()
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message
        : (err as { message?: string })?.message
        || JSON.stringify(err)
        || 'Failed to add item. Please try again.'
      console.error('Error adding item:', err)
      setError(msg)
    }
    setIsUploading(false)
  }

  return (
    <div className="p-6 max-w-2xl mx-auto">
      {physicalLabels.length > 0 && <PhysicalLabelsModal labels={physicalLabels} onClose={() => { setPhysicalLabels([]); onSuccess?.() }} />}
      <h2 className="text-2xl font-bold text-white mb-6">Add New Item</h2>
      <div className="mb-6"><ProductCategorySelect value={category} onChange={value => { setCategory(value); setAddItemType(categoryStockType(value)) }} canCreate={['owner', 'admin'].includes(userProfile?.role || '')} /></div>

      <form onSubmit={handleAddItem} className="space-y-4">
        {error && (
          <div className="p-4 bg-red-100 border-2 border-red-500 text-red-700 text-sm rounded-xl font-bold">
            🚨 {error}
          </div>
        )}

        {/* Image Picker */}
        <div className="flex gap-3 items-center">
          <div className="w-24 h-24 bg-gray-100 rounded-xl flex items-center justify-center overflow-hidden">
            {newImageFile ? (
              <img loading="lazy" src={URL.createObjectURL(newImageFile)} alt="Preview" className="w-full h-full object-cover" />
            ) : (
              <span className="text-4xl text-gray-300">{newItem.name ? newItem.name.substring(0, 2).toUpperCase() : '+'}</span>
            )}
          </div>
          <div className="flex gap-2">
            <label className="px-4 py-2 bg-gray-100 text-gray-600 rounded-xl text-sm font-bold cursor-pointer hover:bg-gray-200">
              📷 Camera
              <input type="file" hidden capture="environment" accept="image/*" onChange={e => setNewImageFile(e.target.files?.[0] || null)} />
            </label>
            <label className="px-4 py-2 bg-gray-100 text-gray-600 rounded-xl text-sm font-bold cursor-pointer hover:bg-gray-200">
              🖼️ Gallery
              <input type="file" hidden accept="image/*" onChange={e => setNewImageFile(e.target.files?.[0] || null)} />
            </label>
          </div>
        </div>

        <div>
          <label className="text-xs font-bold text-lime-glow uppercase">Item Name</label>
          <input required className="w-full p-3 bg-white text-emerald-pine rounded-xl border-2 border-lime-glow font-semibold mt-1"
            placeholder={addItemType === 'fabric' ? 'e.g. Green Silk' : addItemType === 'jewellery' ? 'e.g. Gold Necklace' : addItemType === 'saree' ? 'e.g. Banarasi Silk Saree' : addItemType === 'shirt' ? 'e.g. Cotton Kurta' : 'e.g. Mirae Suit'}
            value={newItem.name} onChange={e => setNewItem({ ...newItem, name: e.target.value })} />
        </div>

        <div>
          <label className="text-xs font-bold text-lime-glow uppercase">Website Product Name (Optional)</label>
          <input className="w-full p-3 bg-white text-emerald-pine rounded-xl border-2 border-lime-glow font-semibold mt-1"
            placeholder="Display name for e-commerce"
            value={newItem.websiteProductName} onChange={e => setNewItem({ ...newItem, websiteProductName: e.target.value })} />
        </div>

        <div>
          <label className="text-xs font-bold text-lime-glow uppercase">SKU / Barcode</label>
          <div className="flex gap-2 mt-1">
            <input className="flex-1 p-3 bg-white text-emerald-pine rounded-xl border-2 border-lime-glow font-mono font-semibold text-sm"
              placeholder="Auto-generated if empty"
              value={newItem.sku} onChange={e => setNewItem({ ...newItem, sku: e.target.value.toUpperCase() })} />
            <button type="button"
              onClick={() => setNewItem({ ...newItem, sku: generateSKU({ name: newItem.name, type: addItemType }) })}
              className="px-3 py-2 bg-lime-glow text-emerald-pine rounded-xl text-xs font-bold hover:bg-lime-300 transition whitespace-nowrap">
              🔄 Generate
            </button>
          </div>
          {newItem.sku && <p className="text-[10px] text-lime-300 mt-1 font-mono">Preview: {newItem.sku}</p>}
        </div>

        {addItemType === 'jewellery' ? (
          <>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="text-xs font-bold text-lime-glow uppercase">Quantity</label>
                <input type="number" required min="1" className="w-full p-3 bg-white text-emerald-pine rounded-xl border-2 border-lime-glow font-semibold mt-1"
                  placeholder="e.g. 10" value={newItem.quantity} onChange={e => setNewItem({ ...newItem, quantity: e.target.value })} />
              </div>
              {!hideCosts && <div>
                <label className="text-xs font-bold text-lime-glow uppercase">Cost Price (₹)</label>
                <input type="number" step="0.01" className="w-full p-3 bg-white text-emerald-pine rounded-xl border-2 border-lime-glow font-semibold mt-1"
                  placeholder="e.g. 1500" value={newItem.costPrice} onChange={e => setNewItem({ ...newItem, costPrice: e.target.value })} />
              </div>}
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="text-xs font-bold text-lime-glow uppercase">Selling Price (₹)</label>
                <input type="number" step="0.01" className="w-full p-3 bg-white text-emerald-pine rounded-xl border-2 border-lime-glow font-semibold mt-1"
                  placeholder="e.g. 2500" value={newItem.sellingPrice} onChange={e => setNewItem({ ...newItem, sellingPrice: e.target.value })} />
              </div>
              <div>
                <label className="text-xs font-bold text-lime-glow uppercase">Color</label>
                <input className="w-full p-3 bg-white text-emerald-pine rounded-xl border-2 border-lime-glow font-semibold mt-1"
                  placeholder="e.g. Gold" value={newItem.color} onChange={e => setNewItem({ ...newItem, color: e.target.value })} />
              </div>
            </div>
            <div>
              <label className="text-xs font-bold text-lime-glow uppercase">Location</label>
              <input className="w-full p-3 bg-white text-emerald-pine rounded-xl border-2 border-lime-glow font-semibold mt-1"
                placeholder="e.g. Display Case 1" value={newItem.location} onChange={e => setNewItem({ ...newItem, location: e.target.value })} />
            </div>
          </>
        ) : addItemType === 'saree' ? (
          <>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="text-xs font-bold text-lime-glow uppercase">Selling Price (₹)</label>
                <input type="number" required step="0.01" className="w-full p-3 bg-white text-emerald-pine rounded-xl border-2 border-lime-glow font-semibold mt-1"
                  placeholder="e.g. 3500" value={newItem.sellingPrice} onChange={e => setNewItem({ ...newItem, sellingPrice: e.target.value })} />
              </div>
              <div>
                <label className="text-xs font-bold text-lime-glow uppercase">Saree Length (m)</label>
                <input type="number" step="0.1" className="w-full p-3 bg-white text-emerald-pine rounded-xl border-2 border-lime-glow font-semibold mt-1"
                  placeholder="e.g. 5.5" value={newItem.sareeLength} onChange={e => setNewItem({ ...newItem, sareeLength: e.target.value })} />
              </div>
            </div>
            <div>
              <label className="text-xs font-bold text-lime-glow uppercase mb-2 block">Stock Breakdown by Size</label>
              <div className="grid grid-cols-3 gap-2">
                {SIZE_ORDER.filter(s => s in newItem.stockBreakdown).map(size => (
                  <div key={size}>
                    <label className="text-[10px] text-lime-glow/70 font-bold uppercase">{size}</label>
                    <input type="number" min="0" className="w-full p-2 bg-white text-emerald-pine rounded-xl border-2 border-lime-glow font-semibold mt-1 text-sm"
                      value={newItem.stockBreakdown[size]}
                      onChange={e => setNewItem({ ...newItem, stockBreakdown: { ...newItem.stockBreakdown, [size]: parseInt(e.target.value) || 0 } })} />
                  </div>
                ))}
              </div>
            </div>
            <div>
              <label className="text-xs font-bold text-lime-glow uppercase">Location</label>
              <input className="w-full p-3 bg-white text-emerald-pine rounded-xl border-2 border-lime-glow font-semibold mt-1"
                placeholder="e.g. Rack C1" value={newItem.location} onChange={e => setNewItem({ ...newItem, location: e.target.value })} />
            </div>
          </>
        ) : addItemType === 'fabric' ? (
          <>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="text-xs font-bold text-lime-glow uppercase">Total Length</label>
                <input type="number" step="0.1" required className="w-full p-3 bg-white text-emerald-pine rounded-xl border-2 border-lime-glow font-semibold mt-1"
                  placeholder="e.g. 10.5" value={newItem.totalLength} onChange={e => setNewItem({ ...newItem, totalLength: e.target.value })} />
              </div>
              <div>
                <label className="text-xs font-bold text-lime-glow uppercase">Unit</label>
                <select className="w-full p-3 bg-white text-emerald-pine rounded-xl border-2 border-lime-glow font-semibold mt-1"
                  value={newItem.unit} onChange={e => setNewItem({ ...newItem, unit: e.target.value })}>
                  <option value="meters">Meters</option>
                  <option value="yards">Yards</option>
                </select>
              </div>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="text-xs font-bold text-lime-glow uppercase">Length per Outfit</label>
                <input type="number" step="0.1" required className="w-full p-3 bg-white text-emerald-pine rounded-xl border-2 border-lime-glow font-semibold mt-1"
                  placeholder="e.g. 2.5" value={newItem.lengthRequiredPerOutfit} onChange={e => setNewItem({ ...newItem, lengthRequiredPerOutfit: e.target.value })} />
              </div>
              {!hideCosts && <div>
                <label className="text-xs font-bold text-lime-glow uppercase">Cost per Meter (₹)</label>
                <input type="number" step="0.01" required className="w-full p-3 bg-white text-emerald-pine rounded-xl border-2 border-lime-glow font-semibold mt-1"
                  placeholder="e.g. 450" value={newItem.costPerMeter} onChange={e => setNewItem({ ...newItem, costPerMeter: e.target.value })} />
              </div>}
            </div>

            <div>
              <label className="text-xs font-bold text-lime-glow uppercase">Selling Price per Meter (₹)</label>
              <input type="number" step="0.01" min="0" required className="w-full p-3 bg-white text-emerald-pine rounded-xl border-2 border-lime-glow font-semibold mt-1"
                placeholder="e.g. 1500" value={newItem.sellingPrice} onChange={e => setNewItem({ ...newItem, sellingPrice: e.target.value })} />
            </div>

            <div>
              <label className="text-xs font-bold text-lime-glow uppercase">Location</label>
              <input className="w-full p-3 bg-white text-emerald-pine rounded-xl border-2 border-lime-glow font-semibold mt-1"
                placeholder="e.g. Shelf A3" value={newItem.location} onChange={e => setNewItem({ ...newItem, location: e.target.value })} />
            </div>

            {/* Extra purchase costs (vendor and invoice come from the purchase invoice below) */}
            {!hideCosts && <div className="bg-gradient-to-r from-emerald-900 to-emerald-800 border-2 border-lime-glow/60 p-4 rounded-2xl space-y-3 mt-4">
              <div className="flex items-center gap-2 mb-2">
                <span className="text-lg">📦</span>
                <h4 className="text-sm font-bold text-lime-glow uppercase">Extra purchase costs</h4>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="text-xs font-bold text-lime-glow uppercase block mb-1">Transport Cost (₹)</label>
                  <input type="number" step="0.01" className="w-full p-3 bg-white text-emerald-pine rounded-xl border-2 border-lime-glow font-semibold"
                    placeholder="0.00" value={newItem.transportCost} onChange={e => setNewItem({ ...newItem, transportCost: e.target.value })} />
                </div>
                <div>
                  <label className="text-xs font-bold text-lime-glow uppercase block mb-1">Other Costs (₹)</label>
                  <input type="number" step="0.01" className="w-full p-3 bg-white text-emerald-pine rounded-xl border-2 border-lime-glow font-semibold"
                    placeholder="0.00" value={newItem.otherCosts} onChange={e => setNewItem({ ...newItem, otherCosts: e.target.value })} />
                </div>
              </div>
              {(newItem.costPerMeter && newItem.totalLength && (newItem.transportCost || newItem.otherCosts)) && (
                <div className="bg-lime-glow/10 border border-lime-glow/30 p-3 rounded-xl">
                  <p className="text-xs text-lime-glow/70 uppercase font-bold mb-1">Actual Cost/Meter</p>
                  <p className="text-xl font-bold text-lime-glow">
                    ₹{calculateActualCost(newItem.costPerMeter, newItem.transportCost, newItem.otherCosts, newItem.totalLength).toFixed(2)}/m
                  </p>
                  <p className="text-xs text-white/60 mt-1">
                    Base: ₹{parsePrice(newItem.costPerMeter).toFixed(2)} +&nbsp;
                    Added: ₹{((parsePrice(newItem.transportCost) + parsePrice(newItem.otherCosts)) / parsePrice(newItem.totalLength)).toFixed(2)}
                  </p>
                </div>
              )}
            </div>}
          </>
        ) : (
          <>  {/* outfit / shirt */}
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="text-xs font-bold text-lime-glow uppercase">Selling Price (₹)</label>
                <input type="number" required className="w-full p-3 bg-white text-emerald-pine rounded-xl border-2 border-lime-glow font-semibold mt-1"
                  placeholder="e.g. 2999" value={newItem.sellingPrice} onChange={e => setNewItem({ ...newItem, sellingPrice: e.target.value })} />
              </div>
              {!hideCosts && <div>
                <label className="text-xs font-bold text-lime-glow uppercase">Stitching Cost (₹)</label>
                <input type="number" className="w-full p-3 bg-white text-emerald-pine rounded-xl border-2 border-lime-glow font-semibold mt-1"
                  placeholder="e.g. 500" value={newItem.stitchingCost} onChange={e => setNewItem({ ...newItem, stitchingCost: e.target.value })} />
              </div>}
            </div>
            <div>
              <label className="text-xs font-bold text-lime-glow uppercase">Fabric Length Required</label>
              <input type="number" step="0.1" className="w-full p-3 bg-white text-emerald-pine rounded-xl border-2 border-lime-glow font-semibold mt-1"
                placeholder="e.g. 2.5" value={newItem.lengthRequiredPerOutfit} onChange={e => setNewItem({ ...newItem, lengthRequiredPerOutfit: e.target.value })} />
            </div>
            <div>
              <label className="text-xs font-bold text-lime-glow uppercase mb-2 block">Stock Breakdown by Size</label>
              <div className="grid grid-cols-3 gap-2">
                {SIZE_ORDER.filter(s => s in newItem.stockBreakdown).map(size => (
                  <div key={size}>
                    <label className="text-[10px] text-lime-glow/70 font-bold uppercase">{size}</label>
                    <input type="number" min="0" className="w-full p-2 bg-white text-emerald-pine rounded-xl border-2 border-lime-glow font-semibold mt-1 text-sm"
                      value={newItem.stockBreakdown[size]}
                      onChange={e => setNewItem({ ...newItem, stockBreakdown: { ...newItem.stockBreakdown, [size]: parseInt(e.target.value) || 0 } })} />
                  </div>
                ))}
              </div>
            </div>
            <div>
              <label className="text-xs font-bold text-lime-glow uppercase">Location</label>
              <input className="w-full p-3 bg-white text-emerald-pine rounded-xl border-2 border-lime-glow font-semibold mt-1"
                placeholder="e.g. Rack B2" value={newItem.location} onChange={e => setNewItem({ ...newItem, location: e.target.value })} />
            </div>
          </>
        )}

        {!hideCosts && <InvoicePicker invoiceId={invoiceId} onInvoiceChange={setInvoiceId} unitCost={unitCost} onUnitCostChange={setUnitCost} costUnit={addItemType === 'fabric' ? 'metre' : 'piece'} />}

        <button
          type="submit"
          disabled={isUploading}
          className="w-full py-4 rounded-xl font-bold text-emerald-pine shadow-lg mt-6 bg-gradient-to-r from-lime-400 to-emerald-300 hover:shadow-xl active:shadow-md disabled:opacity-50 disabled:cursor-not-allowed transition-all"
        >
          {isUploading ? (
            <span className="flex items-center justify-center gap-2">
              <span className="animate-spin">⏳</span> Saving...
            </span>
          ) : (
            <span className="flex items-center justify-center gap-2">
              ✅ Add {category} to Inventory
            </span>
          )}
        </button>
      </form>
    </div>
  )
}
