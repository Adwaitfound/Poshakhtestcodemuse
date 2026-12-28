/* eslint-disable @typescript-eslint/no-unused-vars */
'use client'

import { useState, useEffect, useMemo, useRef } from 'react'
import { supabase } from '@/lib/supabase'
import { STOCK_BREAKDOWN_TEMPLATE, SIZE_ORDER, generatePlaceholderImage, parsePrice, calculateActualCost, uploadImage } from '@/lib/utils'
import { useAuth } from '@/context/AuthProvider'
import { canManageOperations, isOperationsManager } from '@/lib/team-access'
import {
  Search, Plus, Check, X, Clock, CheckCircle, XCircle, Eye, Package, ArrowRight,
  AlertTriangle, Palette, ShoppingBag, Camera, Image as ImageIcon,
  Pencil, Save, Trash2,
} from 'lucide-react'

// ─── Types ───────────────────────────────────────────────────────────────────

interface Vendor { id: string; name?: string; phone?: string }
interface UserProfile { name?: string; role?: string; email?: string }

interface Sample {
  id: string
  name?: string
  website_product_name?: string
  websiteProductName?: string
  type?: string
  image_url?: string
  imageUrl?: string
  sample_status?: string
  sampleStatus?: string
  vendor_name?: string
  vendorName?: string
  location?: string
  total_length?: number | string
  totalLength?: number | string
  unit?: string
  cost_per_meter?: number | string
  costPerMeter?: number | string
  actual_cost_per_meter?: number | string
  actualCostPerMeter?: number | string
  length_required_per_outfit?: number | string
  lengthRequiredPerOutfit?: number | string
  selling_price?: number | string
  sellingPrice?: number | string
  stitching_cost?: number | string
  stitchingCost?: number | string
  stock_breakdown?: Record<string, number | string>
  stockBreakdown?: Record<string, number | string>
  received_date?: string
  receivedDate?: string
  notes?: string
  added_by?: string
  addedBy?: string
  created_at?: string | { toDate?: () => Date; seconds?: number }
  createdAt?: string | { toDate?: () => Date; seconds?: number }
  rejected_by?: string
  rejection_reason?: string
  rejectionReason?: string
  rejected_at?: string
  approved_by?: string
  approvedBy?: string
  approval_note?: string
  approvalNote?: string
  approved_at?: string
  inventory_item_id?: string
  inventoryItemId?: string
  source?: string
  tailorName?: string
  tailorCost?: number | string
  data?: Record<string, unknown> | null
}

const isTailorSample = (sample: Sample) => sample.source === 'tailor_floor'
const isUnnamedTailorSample = (name?: string) => !name || name.startsWith('Unnamed sample')

interface SamplesProps {
  userProfile?: UserProfile
  vendors?: Vendor[]
}

// ─── Status Config ────────────────────────────────────────────────────────────

const STATUS_COLORS: Record<string, { bg: string; text: string; border: string; icon: React.ElementType; label: string }> = {
  pending: { bg: 'bg-yellow-100', text: 'text-yellow-800', border: 'border-yellow-300', icon: Clock, label: 'Pending' },
  approved: { bg: 'bg-green-100', text: 'text-green-800', border: 'border-green-300', icon: CheckCircle, label: 'Approved' },
  rejected: { bg: 'bg-red-100', text: 'text-red-800', border: 'border-red-300', icon: XCircle, label: 'Rejected' },
  added: { bg: 'bg-blue-100', text: 'text-blue-800', border: 'border-blue-300', icon: Package, label: 'In Inventory' },
  fabric_not_found: { bg: 'bg-orange-100', text: 'text-orange-800', border: 'border-orange-300', icon: AlertTriangle, label: 'Fabric Not Found' },
  sourcing: { bg: 'bg-purple-100', text: 'text-purple-800', border: 'border-purple-300', icon: Search, label: 'Sourcing' },
  design_review: { bg: 'bg-pink-100', text: 'text-pink-800', border: 'border-pink-300', icon: Palette, label: 'Design Review' },
  flea_market: { bg: 'bg-teal-100', text: 'text-teal-800', border: 'border-teal-300', icon: ShoppingBag, label: 'Flea Market' },
}

const STATUS_LABELS_DETAIL: Record<string, { label: string; color: string; bg: string; icon: React.ElementType }> = {
  pending: { label: 'Pending Review', color: 'text-yellow-400', bg: 'bg-yellow-900/30', icon: Clock },
  approved: { label: 'Approved', color: 'text-green-400', bg: 'bg-green-900/30', icon: CheckCircle },
  rejected: { label: 'Rejected', color: 'text-red-400', bg: 'bg-red-900/30', icon: XCircle },
  added: { label: 'Added to Inventory', color: 'text-blue-400', bg: 'bg-blue-900/30', icon: Package },
  fabric_not_found: { label: 'Fabric Not Found', color: 'text-orange-400', bg: 'bg-orange-900/30', icon: AlertTriangle },
  sourcing: { label: 'Sourcing', color: 'text-purple-400', bg: 'bg-purple-900/30', icon: Search },
  design_review: { label: 'Design Review', color: 'text-pink-400', bg: 'bg-pink-900/30', icon: Palette },
  flea_market: { label: 'Flea Market Sale', color: 'text-teal-400', bg: 'bg-teal-900/30', icon: ShoppingBag },
}

const SAMPLE_STAGES = [
  { value: 'pending', label: 'Pending Review', emoji: '⏳' },
  { value: 'fabric_not_found', label: 'Fabric Not Found', emoji: '🔍' },
  { value: 'sourcing', label: 'Sourcing Fabric/Material', emoji: '📦' },
  { value: 'design_review', label: 'Design Review', emoji: '🎨' },
  { value: 'flea_market', label: 'Flea Market Sale', emoji: '🏪' },
  { value: 'approved', label: 'Approved', emoji: '✅' },
  { value: 'rejected', label: 'Rejected', emoji: '❌' },
]

// ─── AddSampleModal ───────────────────────────────────────────────────────────

function AddSampleModal({ visible, onClose, onDataChanged, userProfile, vendors = [] }: {
  visible: boolean
  onClose: () => void
  onDataChanged: () => Promise<void>
  userProfile?: UserProfile
  vendors?: Vendor[]
}) {
  const hideCosts = isOperationsManager(useAuth().userProfile)
  const [sampleType, setSampleType] = useState<'fabric' | 'outfit'>('fabric')
  const [sample, setSample] = useState({
    name: '', websiteProductName: '', totalLength: '', unit: 'meters',
    lengthRequiredPerOutfit: '', costPerMeter: '', stockBreakdown: { ...STOCK_BREAKDOWN_TEMPLATE },
    location: '', stitchingCost: '', sellingPrice: '', vendorId: '', receivedDate: '',
    notes: '', transportCost: '', otherCosts: '',
  })
  const [imageFile, setImageFile] = useState<File | null>(null)
  const [isUploading, setIsUploading] = useState(false)
  const [error, setError] = useState('')

  if (!visible) return null

  const resetForm = () => {
    setSample({
      name: '', websiteProductName: '', totalLength: '', unit: 'meters',
      lengthRequiredPerOutfit: '', costPerMeter: '', stockBreakdown: { ...STOCK_BREAKDOWN_TEMPLATE },
      location: '', stitchingCost: '', sellingPrice: '', vendorId: '', receivedDate: '',
      notes: '', transportCost: '', otherCosts: '',
    })
    setImageFile(null)
    setError('')
  }

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!sample.name.trim()) { setError('Sample name is required'); return }
    setIsUploading(true); setError('')
    try {
      let imgUrl = generatePlaceholderImage(sample.name, sampleType === 'fabric' ? '8B5E3C' : '9333EA')
      if (imageFile) imgUrl = await uploadImage(supabase, imageFile)

      const vendor = vendors.find(v => v.id === sample.vendorId)
      const { error: insertError } = await supabase.from('samples').insert([{
        id: crypto.randomUUID(),
        name: sample.name,
        websiteProductName: sample.websiteProductName || null,
        type: sampleType,
        imageUrl: imgUrl,
        sampleStatus: 'pending',
        addedBy: userProfile?.name || 'Unknown',
        location: sample.location || null,
        receivedDate: sample.receivedDate || null,
        notes: sample.notes || null,
        vendorId: sample.vendorId || null,
        vendorName: vendor?.name || null,
        createdAt: new Date().toISOString(),
        created_at: new Date().toISOString(),
        ...(sampleType === 'fabric' && {
          totalLength: sample.totalLength ? parsePrice(sample.totalLength) : null,
          lengthRequiredPerOutfit: sample.lengthRequiredPerOutfit ? parsePrice(sample.lengthRequiredPerOutfit) : null,
          costPerMeter: sample.costPerMeter ? parsePrice(sample.costPerMeter) : null,
          unit: sample.unit || 'meters',
          transportCost: sample.transportCost ? parsePrice(sample.transportCost) : null,
          otherCosts: sample.otherCosts ? parsePrice(sample.otherCosts) : null,
          actualCostPerMeter: (sample.costPerMeter && sample.totalLength)
            ? calculateActualCost(sample.costPerMeter, sample.transportCost, sample.otherCosts, sample.totalLength)
            : null,
        }),
        ...(sampleType === 'outfit' && {
          sellingPrice: sample.sellingPrice ? parsePrice(sample.sellingPrice) : null,
          stitchingCost: sample.stitchingCost ? parsePrice(sample.stitchingCost) : null,
          lengthRequiredPerOutfit: sample.lengthRequiredPerOutfit ? parsePrice(sample.lengthRequiredPerOutfit) : null,
          stockBreakdown: sample.stockBreakdown,
        }),
      }])
      if (insertError) throw insertError
      resetForm()
      await onDataChanged()
      onClose()
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Failed to add sample'
      console.error('Error adding sample:', err)
      setError(msg)
    }
    setIsUploading(false)
  }

  return (
    <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center">
      <div className="absolute inset-0 bg-black/70" onClick={onClose} />
      <div className="relative w-full max-w-lg max-h-[90vh] overflow-y-auto bg-gray-900 rounded-t-3xl sm:rounded-3xl shadow-2xl">
        <div className="sticky top-0 bg-gray-900 border-b border-gray-700 px-6 py-4 flex items-center justify-between rounded-t-3xl z-10">
          <div>
            <h3 className="text-lg font-bold text-white">Add Sample</h3>
            <p className="text-xs text-gray-400">Samples need approval before going to inventory</p>
          </div>
          <button onClick={onClose} className="p-2 rounded-full bg-gray-800 text-gray-400 hover:text-white transition">
            <X className="w-5 h-5" />
          </button>
        </div>
        <form onSubmit={handleSubmit} className="p-6 space-y-4">
          {error && (
            <div className="p-3 bg-red-900/50 border border-red-700 text-red-300 text-sm rounded-xl font-semibold">🚨 {error}</div>
          )}
          <div className="bg-emerald-pine rounded-2xl p-1 flex gap-1 border-2 border-lime-glow">
            <button type="button" onClick={() => setSampleType('fabric')} className={`flex-1 py-2 rounded-xl text-sm font-bold transition-all ${sampleType === 'fabric' ? 'bg-lime-glow text-emerald-pine shadow' : 'text-lime-glow/60'}`}>🧵 Fabric</button>
            <button type="button" onClick={() => setSampleType('outfit')} className={`flex-1 py-2 rounded-xl text-sm font-bold transition-all ${sampleType === 'outfit' ? 'bg-lime-glow text-emerald-pine shadow' : 'text-lime-glow/60'}`}>👗 Outfit</button>
          </div>
          <div className="flex gap-3 items-center">
            <div className="w-20 h-20 bg-gray-800 rounded-xl flex items-center justify-center overflow-hidden border-2 border-gray-700">
              {imageFile ? <img loading="lazy" src={URL.createObjectURL(imageFile)} alt="Preview" className="w-full h-full object-cover" />
                : <span className="text-3xl text-gray-500">{sample.name ? sample.name.substring(0, 2).toUpperCase() : '+'}</span>}
            </div>
            <div className="flex gap-2">
              <label className="px-3 py-2 bg-gray-800 text-gray-300 rounded-xl text-xs font-bold cursor-pointer hover:bg-gray-700 flex items-center gap-1">
                <Camera className="w-3 h-3" /> Camera
                <input type="file" hidden capture="environment" accept="image/*" onChange={e => setImageFile(e.target.files?.[0] || null)} />
              </label>
              <label className="px-3 py-2 bg-gray-800 text-gray-300 rounded-xl text-xs font-bold cursor-pointer hover:bg-gray-700 flex items-center gap-1">
                <ImageIcon className="w-3 h-3" /> Gallery
                <input type="file" hidden accept="image/*" onChange={e => setImageFile(e.target.files?.[0] || null)} />
              </label>
            </div>
          </div>
          <div>
            <label className="text-xs font-bold text-lime-glow uppercase">Sample Name *</label>
            <input required className="w-full p-3 bg-gray-800 text-white rounded-xl border-2 border-gray-600 focus:border-lime-glow font-semibold mt-1 outline-none"
              placeholder={sampleType === 'fabric' ? 'e.g. Silk Brocade Sample' : 'e.g. Anarkali Prototype'}
              value={sample.name} onChange={e => setSample({ ...sample, name: e.target.value })} />
          </div>
          <div>
            <label className="text-xs font-bold text-lime-glow uppercase">Website Product Name (Optional)</label>
            <input className="w-full p-3 bg-gray-800 text-white rounded-xl border-2 border-gray-600 focus:border-lime-glow font-semibold mt-1 outline-none"
              placeholder="Display name for website" value={sample.websiteProductName}
              onChange={e => setSample({ ...sample, websiteProductName: e.target.value })} />
          </div>
          {sampleType === 'fabric' ? (
            <>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="text-xs font-bold text-lime-glow uppercase">Total Length</label>
                  <input type="number" step="0.1" className="w-full p-3 bg-gray-800 text-white rounded-xl border-2 border-gray-600 focus:border-lime-glow font-semibold mt-1 outline-none"
                    placeholder="e.g. 10.5" value={sample.totalLength} onChange={e => setSample({ ...sample, totalLength: e.target.value })} />
                </div>
                <div>
                  <label className="text-xs font-bold text-lime-glow uppercase">Unit</label>
                  <select className="w-full p-3 bg-gray-800 text-white rounded-xl border-2 border-gray-600 focus:border-lime-glow font-semibold mt-1 outline-none"
                    value={sample.unit} onChange={e => setSample({ ...sample, unit: e.target.value })}>
                    <option value="meters">Meters</option><option value="yards">Yards</option>
                  </select>
                </div>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="text-xs font-bold text-lime-glow uppercase">Length per Outfit</label>
                  <input type="number" step="0.1" className="w-full p-3 bg-gray-800 text-white rounded-xl border-2 border-gray-600 focus:border-lime-glow font-semibold mt-1 outline-none"
                    placeholder="e.g. 2.5" value={sample.lengthRequiredPerOutfit} onChange={e => setSample({ ...sample, lengthRequiredPerOutfit: e.target.value })} />
                </div>
                {!hideCosts && <div>
                  <label className="text-xs font-bold text-lime-glow uppercase">Cost per Meter (₹)</label>
                  <input type="number" step="0.01" className="w-full p-3 bg-gray-800 text-white rounded-xl border-2 border-gray-600 focus:border-lime-glow font-semibold mt-1 outline-none"
                    placeholder="e.g. 450" value={sample.costPerMeter} onChange={e => setSample({ ...sample, costPerMeter: e.target.value })} />
                </div>}
              </div>
              <div>
                <label className="text-xs font-bold text-lime-glow uppercase">Location</label>
                <input className="w-full p-3 bg-gray-800 text-white rounded-xl border-2 border-gray-600 focus:border-lime-glow font-semibold mt-1 outline-none"
                  placeholder="e.g. Sample Shelf" value={sample.location} onChange={e => setSample({ ...sample, location: e.target.value })} />
              </div>
              <div>
                <label className="text-xs font-bold text-lime-glow uppercase">Vendor (Optional)</label>
                {vendors.length === 0 ? <p className="text-xs text-yellow-400 mt-1">No vendors available</p> : (
                  <select className="w-full p-3 bg-gray-800 text-white rounded-xl border-2 border-gray-600 focus:border-lime-glow font-semibold mt-1 outline-none"
                    value={sample.vendorId} onChange={e => setSample({ ...sample, vendorId: e.target.value })}>
                    <option value="">-- No Vendor --</option>
                    {vendors.map(v => <option key={v.id} value={v.id}>{v.name} {v.phone ? `(${v.phone})` : ''}</option>)}
                  </select>
                )}
              </div>
              <div className="grid grid-cols-2 gap-3">
                {!hideCosts && <div>
                  <label className="text-xs font-bold text-lime-glow uppercase">Transport Cost (₹)</label>
                  <input type="number" step="0.01" className="w-full p-3 bg-gray-800 text-white rounded-xl border-2 border-gray-600 focus:border-lime-glow font-semibold mt-1 outline-none"
                    placeholder="0" value={sample.transportCost} onChange={e => setSample({ ...sample, transportCost: e.target.value })} />
                </div>}
                {!hideCosts && <div>
                  <label className="text-xs font-bold text-lime-glow uppercase">Other Costs (₹)</label>
                  <input type="number" step="0.01" className="w-full p-3 bg-gray-800 text-white rounded-xl border-2 border-gray-600 focus:border-lime-glow font-semibold mt-1 outline-none"
                    placeholder="0" value={sample.otherCosts} onChange={e => setSample({ ...sample, otherCosts: e.target.value })} />
                </div>}
              </div>
            </>
          ) : (
            <>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="text-xs font-bold text-lime-glow uppercase">Selling Price (₹)</label>
                  <input type="number" className="w-full p-3 bg-gray-800 text-white rounded-xl border-2 border-gray-600 focus:border-lime-glow font-semibold mt-1 outline-none"
                    placeholder="e.g. 2999" value={sample.sellingPrice} onChange={e => setSample({ ...sample, sellingPrice: e.target.value })} />
                </div>
                {!hideCosts && <div>
                  <label className="text-xs font-bold text-lime-glow uppercase">Stitching Cost (₹)</label>
                  <input type="number" className="w-full p-3 bg-gray-800 text-white rounded-xl border-2 border-gray-600 focus:border-lime-glow font-semibold mt-1 outline-none"
                    placeholder="e.g. 500" value={sample.stitchingCost} onChange={e => setSample({ ...sample, stitchingCost: e.target.value })} />
                </div>}
              </div>
              <div>
                <label className="text-xs font-bold text-lime-glow uppercase">Fabric Length Required</label>
                <input type="number" step="0.1" className="w-full p-3 bg-gray-800 text-white rounded-xl border-2 border-gray-600 focus:border-lime-glow font-semibold mt-1 outline-none"
                  placeholder="e.g. 2.5" value={sample.lengthRequiredPerOutfit} onChange={e => setSample({ ...sample, lengthRequiredPerOutfit: e.target.value })} />
              </div>
              <div>
                <label className="text-xs font-bold text-lime-glow uppercase">Location</label>
                <input className="w-full p-3 bg-gray-800 text-white rounded-xl border-2 border-gray-600 focus:border-lime-glow font-semibold mt-1 outline-none"
                  placeholder="e.g. Sample Rack" value={sample.location} onChange={e => setSample({ ...sample, location: e.target.value })} />
              </div>
              <div>
                <label className="text-xs font-bold text-lime-glow uppercase mb-2 block">Stock by Size (if available)</label>
                <div className="grid grid-cols-3 gap-2">
                  {SIZE_ORDER.map(size => (
                    <div key={size} className="flex items-center gap-2">
                      <span className="text-xs text-gray-400 font-bold w-8">{size}</span>
                      <input type="number" min="0" className="flex-1 p-2 bg-gray-800 text-white rounded-lg border border-gray-600 text-sm font-semibold outline-none focus:border-lime-glow"
                        value={sample.stockBreakdown[size] || 0}
                        onChange={e => setSample({ ...sample, stockBreakdown: { ...sample.stockBreakdown, [size]: parseInt(e.target.value) || 0 } })} />
                    </div>
                  ))}
                </div>
              </div>
            </>
          )}
          <div>
            <label className="text-xs font-bold text-lime-glow uppercase">Sample Received Date</label>
            <input type="date" className="w-full p-3 bg-gray-800 text-white rounded-xl border-2 border-gray-600 focus:border-lime-glow font-semibold mt-1 outline-none"
              value={sample.receivedDate} onChange={e => setSample({ ...sample, receivedDate: e.target.value })} />
          </div>
          <div>
            <label className="text-xs font-bold text-lime-glow uppercase">Notes / Comments</label>
            <textarea className="w-full p-3 bg-gray-800 text-white rounded-xl border-2 border-gray-600 focus:border-lime-glow font-semibold mt-1 outline-none resize-none"
              rows={3} placeholder="Any observations about this sample..."
              value={sample.notes} onChange={e => setSample({ ...sample, notes: e.target.value })} />
          </div>
          <button type="submit" disabled={isUploading}
            className="w-full py-4 rounded-xl font-bold text-emerald-pine shadow-lg bg-gradient-to-r from-lime-400 to-emerald-300 hover:shadow-xl active:shadow-md disabled:opacity-50 disabled:cursor-not-allowed transition-all">
            {isUploading ? <span className="flex items-center justify-center gap-2"><span className="animate-spin">⏳</span> Saving...</span>
              : <span className="flex items-center justify-center gap-2">🧪 Add Sample for Review</span>}
          </button>
        </form>
      </div>
    </div>
  )
}

// ─── SampleDetailModal ────────────────────────────────────────────────────────

function SampleDetailModal({ sample, onClose, onApproveSample, onRejectSample, onAddToInventory, onDeleteSample, onUpdateSampleStatus, onEditSample, userRole = 'admin' }: {
  sample: Sample | null
  onClose: () => void
  onApproveSample?: (s: Sample, note?: string) => Promise<void>
  onRejectSample?: (s: Sample, reason: string) => Promise<void>
  onAddToInventory?: (s: Sample, name: string) => Promise<void>
  onDeleteSample?: (s: Sample) => Promise<void>
  onUpdateSampleStatus?: (s: Sample, status: string) => Promise<void>
  onEditSample?: (s: Sample, updates: Partial<Sample> & { imageUrl?: string }) => Promise<void>
  userRole?: string
}) {
  const profile = useAuth().userProfile
  const hideCosts = isOperationsManager(profile)
  const canManage = userRole === 'admin' || canManageOperations(profile)
  const [showRejectForm, setShowRejectForm] = useState(false)
  const [rejectionReason, setRejectionReason] = useState('')
  const [approvalNote, setApprovalNote] = useState('')
  const [showApproveForm, setShowApproveForm] = useState(false)
  const [showStatusChange, setShowStatusChange] = useState(false)
  const [showAddToInventoryForm, setShowAddToInventoryForm] = useState(false)
  const [inventoryName, setInventoryName] = useState('')
  const [isEditing, setIsEditing] = useState(false)
  const [editForm, setEditForm] = useState<Record<string, unknown>>({})
  const [editImageFile, setEditImageFile] = useState<File | null>(null)
  const [isSaving, setIsSaving] = useState(false)
  const editImageRef = useRef<HTMLInputElement>(null)

  if (!sample) return null

  const sampleStatus = sample.sample_status || sample.sampleStatus || 'pending'
  const status = STATUS_LABELS_DETAIL[sampleStatus] || STATUS_LABELS_DETAIL.pending
  const StatusIcon = status.icon
  const isFabric = sample.type === 'fabric'

  const formatDate = (ts: unknown) => {
    if (!ts) return 'N/A'
    if (typeof ts === 'string') return new Date(ts).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' })
    const tsObj = ts as { toDate?: () => Date; seconds?: number }
    const d = tsObj.toDate ? tsObj.toDate() : tsObj.seconds ? new Date(tsObj.seconds * 1000) : new Date()
    return d.toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' })
  }

  const startEditing = () => {
    setEditForm({
      name: sample.name || '',
      websiteProductName: sample.website_product_name || sample.websiteProductName || '',
      vendorName: sample.vendor_name || sample.vendorName || '',
      location: sample.location || '',
      notes: sample.notes || '',
      totalLength: sample.total_length || sample.totalLength || '',
      costPerMeter: sample.cost_per_meter || sample.costPerMeter || '',
      actualCostPerMeter: sample.actual_cost_per_meter || sample.actualCostPerMeter || '',
      lengthRequiredPerOutfit: sample.length_required_per_outfit || sample.lengthRequiredPerOutfit || '',
      unit: sample.unit || 'meters',
      sellingPrice: sample.selling_price || sample.sellingPrice || '',
      stitchingCost: sample.stitching_cost || sample.stitchingCost || '',
      stockBreakdown: { ...(sample.stock_breakdown || sample.stockBreakdown || {}) },
      sampleStatus,
    })
    setEditImageFile(null)
    setIsEditing(true)
  }

  const handleEditSave = async () => {
    if (!editForm.name) return alert('Name is required')
    setIsSaving(true)
    try {
      const updates: Record<string, unknown> = { ...editForm }
      if (editImageFile) updates.imageUrl = await uploadImage(supabase, editImageFile)
      if (onEditSample) await onEditSample(sample, updates as Partial<Sample> & { imageUrl?: string })
      setIsEditing(false)
    } catch (e: unknown) {
      alert('Error saving: ' + (e instanceof Error ? e.message : String(e)))
    }
    setIsSaving(false)
  }

  const imageUrl = sample.image_url || sample.imageUrl

  return (
    <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center">
      <div className="absolute inset-0 bg-black/70" onClick={onClose} />
      <div className="relative w-full max-w-lg max-h-[90vh] overflow-y-auto bg-gray-900 rounded-t-3xl sm:rounded-3xl shadow-2xl">
        <button onClick={onClose} className="absolute top-4 right-4 z-10 p-2 rounded-full bg-black/50 text-white hover:bg-black/70 transition">
          <X className="w-5 h-5" />
        </button>

        {/* Image */}
        {isEditing ? (
          <div className="w-full h-64 bg-gray-800 relative">
            {(editImageFile ? URL.createObjectURL(editImageFile) : imageUrl) ? (
              <img loading="lazy" src={editImageFile ? URL.createObjectURL(editImageFile) : imageUrl} alt="" className="w-full h-full object-cover" />
            ) : <div className="w-full h-full flex items-center justify-center text-gray-500 text-lg">No Image</div>}
            <div className="absolute bottom-3 right-3">
              <input type="file" accept="image/*" ref={editImageRef} className="hidden" onChange={e => { if (e.target.files?.[0]) setEditImageFile(e.target.files[0]) }} />
              <button type="button" onClick={() => editImageRef.current?.click()} className="p-2.5 rounded-full bg-black/60 text-white hover:bg-black/80 transition">
                <Camera className="w-5 h-5" />
              </button>
            </div>
          </div>
        ) : imageUrl ? (
          <div className="w-full h-64 bg-gray-800"><img loading="lazy" src={imageUrl} alt={sample.name} className="w-full h-full object-cover" /></div>
        ) : null}

        <div className="p-6 space-y-4">
          {isEditing ? (
            <div className="space-y-3">
              <div>
                <label className="text-[10px] uppercase font-bold text-gray-400">Name *</label>
                <input className="w-full p-3 bg-gray-800 text-white rounded-xl mt-1 border border-gray-700 text-sm"
                  value={String(editForm.name || '')} onChange={e => setEditForm({ ...editForm, name: e.target.value })} />
              </div>
              <div>
                <label className="text-[10px] uppercase font-bold text-gray-400">Website Product Name</label>
                <input className="w-full p-3 bg-gray-800 text-white rounded-xl mt-1 border border-gray-700 text-sm"
                  value={String(editForm.websiteProductName || '')} onChange={e => setEditForm({ ...editForm, websiteProductName: e.target.value })} />
              </div>
              <div>
                <label className="text-[10px] uppercase font-bold text-gray-400">Status</label>
                <select className="w-full p-3 bg-gray-800 text-white rounded-xl mt-1 border border-gray-700 text-sm"
                  value={String(editForm.sampleStatus || 'pending')} onChange={e => setEditForm({ ...editForm, sampleStatus: e.target.value })}>
                  {SAMPLE_STAGES.map(s => <option key={s.value} value={s.value}>{s.emoji} {s.label}</option>)}
                  <option value="added">📦 In Inventory</option>
                </select>
              </div>
              {isFabric && (
                <>
                  <div className="grid grid-cols-2 gap-3">
                    <div>
                      <label className="text-[10px] uppercase font-bold text-gray-400">Total Length</label>
                      <input type="number" className="w-full p-3 bg-gray-800 text-white rounded-xl mt-1 border border-gray-700 text-sm"
                        value={String(editForm.totalLength || '')} onChange={e => setEditForm({ ...editForm, totalLength: e.target.value })} />
                    </div>
                    <div>
                      <label className="text-[10px] uppercase font-bold text-gray-400">Unit</label>
                      <select className="w-full p-3 bg-gray-800 text-white rounded-xl mt-1 border border-gray-700 text-sm"
                        value={String(editForm.unit || 'meters')} onChange={e => setEditForm({ ...editForm, unit: e.target.value })}>
                        <option value="meters">Meters</option><option value="yards">Yards</option>
                      </select>
                    </div>
                  </div>
                  <div className="grid grid-cols-2 gap-3">
                    {!hideCosts && <div>
                      <label className="text-[10px] uppercase font-bold text-gray-400">Cost/Meter</label>
                      <input type="number" className="w-full p-3 bg-gray-800 text-white rounded-xl mt-1 border border-gray-700 text-sm"
                        value={String(editForm.costPerMeter || '')} onChange={e => setEditForm({ ...editForm, costPerMeter: e.target.value })} />
                    </div>}
                    {!hideCosts && <div>
                      <label className="text-[10px] uppercase font-bold text-gray-400">Actual Cost/Meter</label>
                      <input type="number" className="w-full p-3 bg-gray-800 text-white rounded-xl mt-1 border border-gray-700 text-sm"
                        value={String(editForm.actualCostPerMeter || '')} onChange={e => setEditForm({ ...editForm, actualCostPerMeter: e.target.value })} />
                    </div>}
                  </div>
                </>
              )}
              {!isFabric && (
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="text-[10px] uppercase font-bold text-gray-400">Selling Price</label>
                    <input type="number" className="w-full p-3 bg-gray-800 text-white rounded-xl mt-1 border border-gray-700 text-sm"
                      value={String(editForm.sellingPrice || '')} onChange={e => setEditForm({ ...editForm, sellingPrice: e.target.value })} />
                  </div>
                  {!hideCosts && <div>
                    <label className="text-[10px] uppercase font-bold text-gray-400">Stitching Cost</label>
                    <input type="number" className="w-full p-3 bg-gray-800 text-white rounded-xl mt-1 border border-gray-700 text-sm"
                      value={String(editForm.stitchingCost || '')} onChange={e => setEditForm({ ...editForm, stitchingCost: e.target.value })} />
                  </div>}
                </div>
              )}
              <div>
                <label className="text-[10px] uppercase font-bold text-gray-400">Vendor</label>
                <input className="w-full p-3 bg-gray-800 text-white rounded-xl mt-1 border border-gray-700 text-sm"
                  value={String(editForm.vendorName || '')} onChange={e => setEditForm({ ...editForm, vendorName: e.target.value })} />
              </div>
              <div>
                <label className="text-[10px] uppercase font-bold text-gray-400">Location</label>
                <input className="w-full p-3 bg-gray-800 text-white rounded-xl mt-1 border border-gray-700 text-sm"
                  value={String(editForm.location || '')} onChange={e => setEditForm({ ...editForm, location: e.target.value })} />
              </div>
              <div>
                <label className="text-[10px] uppercase font-bold text-gray-400">Notes</label>
                <textarea className="w-full p-3 bg-gray-800 text-white rounded-xl mt-1 border border-gray-700 text-sm resize-none"
                  rows={3} value={String(editForm.notes || '')} onChange={e => setEditForm({ ...editForm, notes: e.target.value })} />
              </div>
              <div className="flex gap-2 pt-2">
                <button onClick={handleEditSave} disabled={isSaving}
                  className="flex-1 py-3 bg-gradient-to-r from-lime-400 to-emerald-400 text-emerald-pine rounded-xl text-sm font-bold flex items-center justify-center gap-2 disabled:opacity-50 active:scale-95 transition">
                  <Save className="w-4 h-4" /> {isSaving ? 'Saving...' : 'Save Changes'}
                </button>
                <button onClick={() => setIsEditing(false)} className="px-6 py-3 bg-gray-700 text-gray-300 rounded-xl text-sm font-bold hover:bg-gray-600 transition">Cancel</button>
              </div>
            </div>
          ) : (
            <>
              <div>
                <div className="flex items-center gap-2 mb-1">
                  <span className="text-[10px] uppercase font-bold text-gray-400">{isFabric ? '🧵 Fabric Sample' : '👗 Outfit Sample'}</span>
                </div>
                <h3 className="text-xl font-bold text-white">{sample.name}</h3>
                {(sample.website_product_name || sample.websiteProductName) && (
                  <p className="text-sm text-gray-400 mt-0.5">{sample.website_product_name || sample.websiteProductName}</p>
                )}
                <div className={`inline-flex items-center gap-1.5 mt-2 px-3 py-1.5 rounded-full ${status.bg} ${status.color} text-xs font-bold`}>
                  <StatusIcon className="w-3.5 h-3.5" />
                  {status.label}
                </div>
              </div>

              {isTailorSample(sample) && (
                <div className="bg-violet-900/20 border border-violet-700/50 rounded-xl p-3 text-xs text-violet-100 space-y-1">
                  <p className="font-bold text-violet-300">✂️ Stitched on Tailor Floor</p>
                  <p>By {sample.tailorName || String(sample.data?.tailor || 'tailor')}{sample.data?.stitchedOn ? ` on ${String(sample.data.stitchedOn).slice(0, 10)}` : ''}{!hideCosts && sample.tailorCost ? ` · tailor paid ₹${Number(sample.tailorCost).toLocaleString()}` : ''}</p>
                  {Boolean(sample.data?.loggedProduct) && <p>Logged as “{String(sample.data?.loggedProduct)}”</p>}
                  {Boolean(sample.data?.tailorLedgerId) && <p className="text-violet-300/70">Tailor Floor ref {String(sample.data?.tailorLedgerId)}</p>}
                  {sampleStatus === 'added'
                    ? <p className="text-emerald-300">Added to Inventory{sample.data?.inventoryName ? ` as “${String(sample.data.inventoryName)}”` : ''}.</p>
                    : <p className="text-violet-200/80">These pieces are not in sellable stock yet. Approve, then Add to Main Inventory with its final name.</p>}
                </div>
              )}

              <div className="grid grid-cols-2 gap-3">
                {isFabric && (
                  <>
                    {(sample.total_length || sample.totalLength) && (
                      <div className="bg-gray-800 rounded-xl p-3">
                        <p className="text-[10px] text-gray-400 uppercase font-bold">Total Length</p>
                        <p className="text-white font-bold text-lg">{sample.total_length || sample.totalLength} {sample.unit || 'meters'}</p>
                      </div>
                    )}
                    {!hideCosts && (sample.cost_per_meter || sample.costPerMeter) && (
                      <div className="bg-gray-800 rounded-xl p-3">
                        <p className="text-[10px] text-gray-400 uppercase font-bold">Cost/Meter</p>
                        <p className="text-white font-bold text-lg">₹{parseFloat(String(sample.cost_per_meter || sample.costPerMeter)).toFixed(2)}</p>
                      </div>
                    )}
                    {!hideCosts && (sample.actual_cost_per_meter || sample.actualCostPerMeter) && (
                      <div className="bg-gray-800 rounded-xl p-3">
                        <p className="text-[10px] text-gray-400 uppercase font-bold">Actual Cost/Meter</p>
                        <p className="text-lime-glow font-bold text-lg">₹{parseFloat(String(sample.actual_cost_per_meter || sample.actualCostPerMeter)).toFixed(2)}</p>
                      </div>
                    )}
                  </>
                )}
                {!isFabric && (
                  <>
                    {(sample.selling_price || sample.sellingPrice) && (
                      <div className="bg-gray-800 rounded-xl p-3">
                        <p className="text-[10px] text-gray-400 uppercase font-bold">Selling Price</p>
                        <p className="text-white font-bold text-lg">₹{parseFloat(String(sample.selling_price || sample.sellingPrice)).toFixed(0)}</p>
                      </div>
                    )}
                    {!hideCosts && (sample.stitching_cost || sample.stitchingCost) && (
                      <div className="bg-gray-800 rounded-xl p-3">
                        <p className="text-[10px] text-gray-400 uppercase font-bold">Stitching Cost</p>
                        <p className="text-white font-bold text-lg">₹{parseFloat(String(sample.stitching_cost || sample.stitchingCost)).toFixed(0)}</p>
                      </div>
                    )}
                  </>
                )}
              </div>

              {!isFabric && (sample.stock_breakdown || sample.stockBreakdown) && (
                <div className="bg-gray-800 rounded-xl p-3">
                  <p className="text-[10px] text-gray-400 uppercase font-bold mb-2">Stock by Size</p>
                  <div className="flex gap-2 flex-wrap">
                    {SIZE_ORDER.map(size => {
                      const sbd = (sample.stock_breakdown || sample.stockBreakdown) as Record<string, number | string>
                      const qty = sbd?.[size] ?? 0
                      return (
                      <div key={size} className={`px-3 py-1.5 rounded-lg text-center min-w-[48px] ${parseInt(String(qty)) > 0 ? 'bg-emerald-pine text-lime-glow' : 'bg-gray-700 text-gray-500'}`}>
                        <span className="text-[10px] font-bold block">{size}</span>
                        <span className="text-sm font-bold">{qty || 0}</span>
                      </div>
                      )
                    })}
                  </div>
                </div>
              )}

              <div className="space-y-2">
                {(sample.vendor_name || sample.vendorName) && (
                  <div className="flex items-center justify-between bg-gray-800 rounded-xl p-3">
                    <span className="text-xs text-gray-400 font-bold">Vendor</span>
                    <span className="text-sm text-white font-semibold">{sample.vendor_name || sample.vendorName}</span>
                  </div>
                )}
                {sample.location && (
                  <div className="flex items-center justify-between bg-gray-800 rounded-xl p-3">
                    <span className="text-xs text-gray-400 font-bold">Location</span>
                    <span className="text-sm text-white font-semibold">{sample.location}</span>
                  </div>
                )}
                {(sample.received_date || sample.receivedDate) && (
                  <div className="flex items-center justify-between bg-gray-800 rounded-xl p-3">
                    <span className="text-xs text-gray-400 font-bold">Received</span>
                    <span className="text-sm text-white font-semibold">{sample.received_date || sample.receivedDate}</span>
                  </div>
                )}
                {(sample.added_by || sample.addedBy) && (
                  <div className="flex items-center justify-between bg-gray-800 rounded-xl p-3">
                    <span className="text-xs text-gray-400 font-bold">Added By</span>
                    <span className="text-sm text-white font-semibold">{sample.added_by || sample.addedBy}</span>
                  </div>
                )}
                {(sample.created_at || sample.createdAt) && (
                  <div className="flex items-center justify-between bg-gray-800 rounded-xl p-3">
                    <span className="text-xs text-gray-400 font-bold">Created</span>
                    <span className="text-sm text-white font-semibold">{formatDate(sample.created_at || sample.createdAt)}</span>
                  </div>
                )}
              </div>

              {sample.notes && (
                <div className="bg-gray-800 rounded-xl p-3">
                  <p className="text-[10px] text-gray-400 uppercase font-bold mb-1">Notes</p>
                  <p className="text-sm text-gray-200">{sample.notes}</p>
                </div>
              )}

              {sampleStatus === 'rejected' && (sample.rejection_reason || sample.rejectionReason) && (
                <div className="bg-red-900/30 border border-red-700/50 rounded-xl p-3">
                  <p className="text-[10px] text-red-400 uppercase font-bold mb-1">Rejection Reason</p>
                  <p className="text-sm text-red-200">{sample.rejection_reason || sample.rejectionReason}</p>
                </div>
              )}

              {sampleStatus === 'approved' && (sample.approval_note || sample.approvalNote) && (
                <div className="bg-green-900/30 border border-green-700/50 rounded-xl p-3">
                  <p className="text-[10px] text-green-400 uppercase font-bold mb-1">Approval Note</p>
                  <p className="text-sm text-green-200">{sample.approval_note || sample.approvalNote}</p>
                </div>
              )}

              {sampleStatus === 'added' && (
                <div className="bg-blue-900/30 border border-blue-700/50 rounded-xl p-3">
                  <p className="text-[10px] text-blue-400 uppercase font-bold mb-1">Added to Inventory</p>
                  <p className="text-sm text-blue-200">This sample has been added to the main inventory.</p>
                </div>
              )}
            </>
          )}

          {/* Approve Form */}
          {showApproveForm && (
            <div className="bg-green-900/20 border border-green-700/50 rounded-xl p-4 space-y-3">
              <p className="text-sm font-bold text-green-400">Approve this sample?</p>
              <textarea className="w-full p-3 bg-gray-800 text-white rounded-xl border border-green-700 text-sm outline-none resize-none"
                rows={2} placeholder="Optional: Add a note..." value={approvalNote} onChange={e => setApprovalNote(e.target.value)} />
              <div className="flex gap-2">
                <button onClick={() => { if (onApproveSample) onApproveSample(sample, approvalNote); setShowApproveForm(false); setApprovalNote('') }}
                  className="flex-1 py-2 bg-green-600 text-white rounded-lg text-sm font-bold hover:bg-green-500 transition flex items-center justify-center gap-1">
                  <Check className="w-4 h-4" /> Confirm Approval
                </button>
                <button onClick={() => setShowApproveForm(false)} className="px-4 py-2 bg-gray-700 text-gray-300 rounded-lg text-sm font-bold hover:bg-gray-600 transition">Cancel</button>
              </div>
            </div>
          )}

          {/* Reject Form */}
          {showRejectForm && (
            <div className="bg-red-900/20 border border-red-700/50 rounded-xl p-4 space-y-3">
              <p className="text-sm font-bold text-red-400">Reject this sample?</p>
              <textarea className="w-full p-3 bg-gray-800 text-white rounded-xl border border-red-700 text-sm outline-none resize-none"
                rows={2} placeholder="Reason for rejection (required)..." value={rejectionReason}
                onChange={e => setRejectionReason(e.target.value)} required />
              <div className="flex gap-2">
                <button onClick={() => { if (!rejectionReason.trim()) return; if (onRejectSample) onRejectSample(sample, rejectionReason); setShowRejectForm(false); setRejectionReason('') }}
                  disabled={!rejectionReason.trim()}
                  className="flex-1 py-2 bg-red-600 text-white rounded-lg text-sm font-bold hover:bg-red-500 transition flex items-center justify-center gap-1 disabled:opacity-50">
                  <XCircle className="w-4 h-4" /> Confirm Rejection
                </button>
                <button onClick={() => setShowRejectForm(false)} className="px-4 py-2 bg-gray-700 text-gray-300 rounded-lg text-sm font-bold hover:bg-gray-600 transition">Cancel</button>
              </div>
            </div>
          )}

          {/* Status Change */}
          {showStatusChange && canManage && (
            <div className="bg-gray-800 border border-gray-600 rounded-xl p-4 space-y-3">
              <p className="text-sm font-bold text-white">Change Sample Stage</p>
              <div className="grid grid-cols-2 gap-2">
                {SAMPLE_STAGES.filter(s => s.value !== sampleStatus && s.value !== 'approved' && s.value !== 'rejected').map(stage => (
                  <button key={stage.value}
                    onClick={() => { if (onUpdateSampleStatus) onUpdateSampleStatus(sample, stage.value); setShowStatusChange(false) }}
                    className="py-2.5 px-3 bg-gray-700 hover:bg-gray-600 text-white rounded-lg text-xs font-bold transition text-left flex items-center gap-2">
                    <span>{stage.emoji}</span> {stage.label}
                  </button>
                ))}
              </div>
              <button onClick={() => setShowStatusChange(false)} className="w-full py-2 bg-gray-700 text-gray-400 rounded-lg text-xs font-bold hover:bg-gray-600 transition">Cancel</button>
            </div>
          )}

          {/* Add to Inventory Form */}
          {showAddToInventoryForm && (
            <div className="bg-emerald-900/20 border border-emerald-700/50 rounded-xl p-4 space-y-3">
              <p className="text-sm font-bold text-emerald-400">Add to Main Inventory</p>
              <div>
                <label className="text-[10px] uppercase font-bold text-gray-400">Inventory Name *</label>
                <input className="w-full p-3 bg-gray-800 text-white rounded-xl mt-1 border border-emerald-700 text-sm outline-none"
                  value={inventoryName} onChange={e => setInventoryName(e.target.value)}
                  placeholder="Name for inventory..." autoFocus />
              </div>
              <div className="flex gap-2 pt-1">
                <button onClick={() => { if (!inventoryName.trim()) { alert('Name is required'); return } if (isTailorSample(sample) && isUnnamedTailorSample(inventoryName.trim())) { alert('Give this sample its final product name first'); return } if (onAddToInventory) onAddToInventory(sample, inventoryName.trim()); setShowAddToInventoryForm(false) }}
                  className="flex-1 py-2.5 bg-gradient-to-r from-lime-400 to-emerald-400 text-emerald-pine rounded-lg text-sm font-bold flex items-center justify-center gap-1 active:scale-95 transition">
                  <ArrowRight className="w-4 h-4" /> Add to Inventory
                </button>
                <button onClick={() => setShowAddToInventoryForm(false)} className="px-4 py-2.5 bg-gray-700 text-gray-300 rounded-lg text-sm font-bold hover:bg-gray-600 transition">Cancel</button>
              </div>
            </div>
          )}

          {/* Action Buttons */}
          {!showApproveForm && !showRejectForm && !showStatusChange && !isEditing && !showAddToInventoryForm && (
            <div className="space-y-2 pt-2">
              {canManage && (
                <button onClick={startEditing}
                  className="w-full py-3 bg-gray-800 border border-gray-600 text-white rounded-xl text-sm font-bold hover:bg-gray-700 transition flex items-center justify-center gap-2">
                  <Pencil className="w-4 h-4" /> Edit Sample
                </button>
              )}
              {(['pending', 'fabric_not_found', 'sourcing', 'design_review', 'flea_market'].includes(sampleStatus)) && canManage && (
                <>
                  <div className="flex gap-2">
                    <button onClick={() => setShowApproveForm(true)}
                      className="flex-1 py-3 bg-green-600 text-white rounded-xl text-sm font-bold hover:bg-green-500 transition flex items-center justify-center gap-2">
                      <Check className="w-4 h-4" /> Approve
                    </button>
                    <button onClick={() => setShowRejectForm(true)}
                      className="flex-1 py-3 bg-red-600 text-white rounded-xl text-sm font-bold hover:bg-red-500 transition flex items-center justify-center gap-2">
                      <XCircle className="w-4 h-4" /> Reject
                    </button>
                  </div>
                  <button onClick={() => setShowStatusChange(true)}
                    className="w-full py-3 bg-gray-800 border border-gray-600 text-gray-200 rounded-xl text-sm font-bold hover:bg-gray-700 transition flex items-center justify-center gap-2">
                    🔄 Change Stage
                  </button>
                </>
              )}
              {sampleStatus === 'approved' && canManage && (
                <button onClick={() => { const suggested = sample.website_product_name || sample.websiteProductName || sample.name || ''; setInventoryName(isTailorSample(sample) && isUnnamedTailorSample(suggested) ? '' : suggested); setShowAddToInventoryForm(true) }}
                  className="w-full py-3 bg-gradient-to-r from-lime-400 to-emerald-400 text-emerald-pine rounded-xl text-sm font-bold hover:shadow-lg transition flex items-center justify-center gap-2">
                  <ArrowRight className="w-4 h-4" /> Add to Main Inventory
                </button>
              )}
              {sampleStatus === 'rejected' && canManage && (
                <button onClick={() => { if (onDeleteSample) onDeleteSample(sample) }}
                  className="w-full py-3 bg-gray-700 text-red-400 rounded-xl text-sm font-bold hover:bg-gray-600 transition flex items-center justify-center gap-2">
                  <Trash2 className="w-4 h-4" /> Delete Sample
                </button>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  )
}

// ─── Main Samples Component ───────────────────────────────────────────────────

export default function Samples({ userProfile, vendors = [] }: SamplesProps) {
  const profile = useAuth().userProfile
  const hideCosts = isOperationsManager(profile)
  const canManage = userProfile?.role === 'admin' || canManageOperations(profile)
  const [sampleItems, setSampleItems] = useState<Sample[]>([])
  const [loading, setLoading] = useState(true)
  const [showAddModal, setShowAddModal] = useState(false)
  const [viewSample, setViewSample] = useState<Sample | null>(null)
  const [searchTerm, setSearchTerm] = useState('')
  const [statusFilter, setStatusFilter] = useState('all')
  const [typeFilter, setTypeFilter] = useState('all')

  const loadSamples = async () => {
    try {
      // Select * so new schema fields (e.g. linkedVendors, manualSoldCount) flow through.
      // The samples table uses camelCase column names — listing snake_case columns here
      // previously caused PostgREST to reject the whole query.
      const { data, error } = await supabase
        .from('samples')
        .select('*')
        .order('createdAt', { ascending: false })
      if (error) throw error
      setSampleItems(data || [])
    } catch (err) {
      console.error('Error loading samples:', err)
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => { loadSamples() }, [])

  const handleApproveSample = async (sample: Sample, note = '') => {
    const { error } = await supabase.from('samples').update({
      sampleStatus: 'approved',
      approvedBy: userProfile?.name || 'Unknown',
      approvalNote: note || null,
      approvedAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    }).eq('id', sample.id)
    if (error) { alert('Error approving: ' + error.message); return }
    await loadSamples()
  }

  const handleRejectSample = async (sample: Sample, reason: string) => {
    const { error } = await supabase.from('samples').update({
      sampleStatus: 'rejected',
      rejectedBy: userProfile?.name || 'Unknown',
      rejectionReason: reason,
      rejectedAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    }).eq('id', sample.id)
    if (!error) {
      setViewSample(null)
      await loadSamples()
    }
  }

  const handleAddToInventory = async (sample: Sample, name: string) => {
    const inventoryId = crypto.randomUUID()
    const fromTailor = isTailorSample(sample)
    const { error: invError } = await supabase.from('fabrics').insert([{
      id: inventoryId,
      name,
      sampleId: sample.id,
      websiteProductName: sample.website_product_name || sample.websiteProductName || null,
      type: sample.type,
      imageUrl: sample.image_url || sample.imageUrl || null,
      location: sample.location || null,
      fromSample: true,
      vendorName: sample.vendor_name || sample.vendorName || null,
      createdAt: new Date().toISOString(),
      ...(sample.type === 'fabric' && {
        totalLength: sample.total_length || sample.totalLength || 0,
        currentLength: sample.total_length || sample.totalLength || 0,
        unit: sample.unit || 'meters',
        costPerMeter: sample.cost_per_meter || sample.costPerMeter || 0,
        actualCostPerMeter: sample.actual_cost_per_meter || sample.actualCostPerMeter || null,
        lengthRequiredPerOutfit: sample.length_required_per_outfit || sample.lengthRequiredPerOutfit || 0,
        currentOrderStatus: 'None',
      }),
      ...(sample.type === 'outfit' && {
        sellingPrice: sample.selling_price || sample.sellingPrice || 0,
        stitchingCost: sample.stitching_cost || sample.stitchingCost || 0,
        stockBreakdown: fromTailor
          ? { ...STOCK_BREAKDOWN_TEMPLATE, ...(sample.stock_breakdown || sample.stockBreakdown || {}) }
          : sample.stock_breakdown || sample.stockBreakdown || {},
      }),
    }])
    if (invError) { console.error('Error adding to inventory:', invError); alert('Could not add to inventory: ' + invError.message); return }

    const { error: sampleError } = await supabase.from('samples').update({
      sampleStatus: 'added',
      inventoryItemId: inventoryId,
      addedToInventoryAt: new Date().toISOString(),
      addedToInventoryBy: userProfile?.name || 'Unknown',
      ...(fromTailor && { name, data: { ...(sample.data || {}), inventoryName: name, inventoryItemId: inventoryId } }),
    }).eq('id', sample.id)
    if (sampleError) alert(`Added "${name}" to inventory, but the sample could not be marked as added: ${sampleError.message}`)
    setViewSample(null)
    await loadSamples()
  }

  const handleDeleteSample = async (sample: Sample) => {
    const { error } = await supabase.from('samples').delete().eq('id', sample.id)
    if (!error) {
      setViewSample(null)
      await loadSamples()
    }
  }

  const handleUpdateSampleStatus = async (sample: Sample, newStatus: string) => {
    const { error } = await supabase.from('samples').update({
      sampleStatus: newStatus,
      updatedAt: new Date().toISOString(),
    }).eq('id', sample.id)
    if (error) { alert('Error updating stage: ' + error.message); return }
    await loadSamples()
  }

  const handleEditSample = async (sample: Sample, updates: Partial<Sample> & { imageUrl?: string }) => {
    const cleanUpdates: Record<string, unknown> = {
      name: updates.name,
      websiteProductName: updates.websiteProductName || null,
      vendorName: updates.vendorName || null,
      location: updates.location || null,
      notes: updates.notes || null,
      sampleStatus: updates.sampleStatus || sample.sample_status || sample.sampleStatus,
      updatedAt: new Date().toISOString(),
    }
    if (updates.imageUrl) cleanUpdates.imageUrl = updates.imageUrl

    const sampleStatus = sample.type === 'fabric'
      ? { totalLength: updates.totalLength || null, costPerMeter: updates.costPerMeter || null,
          actualCostPerMeter: updates.actualCostPerMeter || null,
          lengthRequiredPerOutfit: updates.lengthRequiredPerOutfit || null, unit: updates.unit || 'meters' }
      : { sellingPrice: updates.sellingPrice || null, stitchingCost: updates.stitchingCost || null,
          stockBreakdown: (updates.stockBreakdown as Record<string, number | string>) || null }

    const { error } = await supabase.from('samples').update({ ...cleanUpdates, ...sampleStatus }).eq('id', sample.id)
    if (error) { alert('Error saving: ' + error.message); return }
    setViewSample(null)
    await loadSamples()
  }

  const filteredSamples = useMemo(() => {
    let list = [...sampleItems]
    if (searchTerm) {
      const term = searchTerm.toLowerCase()
      list = list.filter(s =>
        (s.name && s.name.toLowerCase().includes(term)) ||
        (s.vendor_name && s.vendor_name.toLowerCase().includes(term)) ||
        (s.notes && s.notes.toLowerCase().includes(term))
      )
    }
    const ss = (s: Sample) => s.sample_status || s.sampleStatus || 'pending'
    if (statusFilter === 'in_progress') {
      list = list.filter(s => ['fabric_not_found', 'sourcing', 'design_review', 'flea_market'].includes(ss(s)))
    } else if (statusFilter !== 'all') {
      list = list.filter(s => ss(s) === statusFilter)
    }
    if (typeFilter !== 'all') list = list.filter(s => s.type === typeFilter)
    list.sort((a, b) => {
      const order: Record<string, number> = { pending: 0, fabric_not_found: 0.5, sourcing: 0.5, design_review: 0.5, flea_market: 0.5, approved: 1, rejected: 2, added: 3 }
      const diff = (order[ss(a)] || 0) - (order[ss(b)] || 0)
      if (diff !== 0) return diff
      const da = a.created_at ? new Date(String(a.created_at)).getTime() : 0
      const db = b.created_at ? new Date(String(b.created_at)).getTime() : 0
      return db - da
    })
    return list
  }, [sampleItems, searchTerm, statusFilter, typeFilter])

  const counts = useMemo(() => {
    const c: Record<string, number> = { all: sampleItems.length, pending: 0, approved: 0, rejected: 0, added: 0, fabric_not_found: 0, sourcing: 0, design_review: 0, flea_market: 0, in_progress: 0 }
    sampleItems.forEach(s => {
      const st = s.sample_status || s.sampleStatus || 'pending'
      c[st] = (c[st] || 0) + 1
      if (['fabric_not_found', 'sourcing', 'design_review', 'flea_market'].includes(st)) c.in_progress = (c.in_progress || 0) + 1
    })
    return c
  }, [sampleItems])

  const formatDate = (ts: unknown) => {
    if (!ts) return ''
    const d = typeof ts === 'string' ? new Date(ts) : new Date()
    return d.toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: '2-digit' })
  }

  return (
    <div className="space-y-4 fade-in">
      {/* Header */}
      <div className="flex justify-between items-center mb-2">
        <div>
          <h2 className="text-2xl font-bold text-white">Sample Inventory</h2>
          <p className="text-xs text-gray-400 mt-1">Review samples before adding to main inventory</p>
        </div>
        <button onClick={() => setShowAddModal(true)}
          className="text-sm bg-lime-glow text-emerald-pine px-4 py-2 rounded-full font-bold shadow-lg hover:shadow-xl flex items-center gap-1">
          <Plus className="w-4 h-4" /> Add Sample
        </button>
      </div>

      {/* Stats */}
      <div className="grid grid-cols-3 gap-2">
        {[
          { key: 'pending', label: 'Pending', color: 'from-yellow-500 to-amber-500', count: counts.pending },
          { key: 'in_progress', label: 'In Progress', color: 'from-orange-500 to-purple-500', count: counts.in_progress },
          { key: 'approved', label: 'Approved', color: 'from-green-500 to-emerald-500', count: counts.approved },
        ].map(stat => (
          <button key={stat.key}
            onClick={() => setStatusFilter(statusFilter === stat.key ? 'all' : stat.key)}
            className={`p-3 rounded-2xl text-center transition-all ${statusFilter === stat.key ? `bg-gradient-to-br ${stat.color} text-white shadow-lg scale-105` : 'bg-gray-800 text-gray-300 hover:bg-gray-700'}`}>
            <p className="text-xl font-bold">{stat.count}</p>
            <p className="text-[10px] font-semibold uppercase">{stat.label}</p>
          </button>
        ))}
      </div>

      {/* Search & Filters */}
      <div className="flex gap-2">
        <div className="relative flex-1">
          <span className="absolute inset-y-0 left-0 pl-3 flex items-center text-gray-400"><Search className="w-5 h-5" /></span>
          <input className="w-full pl-10 p-3 bg-white rounded-xl border-2 border-lime-glow shadow-sm text-sm text-gray-900 placeholder-gray-400"
            placeholder="Search samples..." value={searchTerm} onChange={e => setSearchTerm(e.target.value)} />
        </div>
        <select className="text-xs bg-white border-2 border-lime-glow rounded-lg p-2 text-emerald-pine font-semibold outline-none shadow-sm"
          value={typeFilter} onChange={e => setTypeFilter(e.target.value)}>
          <option value="all">All Types</option>
          <option value="fabric">Fabrics</option>
          <option value="outfit">Outfits</option>
        </select>
      </div>

      {/* Filter pills */}
      <div className="flex space-x-2 overflow-x-auto no-scrollbar pb-2">
        {[
          { key: 'all', label: 'All' }, { key: 'pending', label: 'Pending' },
          { key: 'fabric_not_found', label: '🔍 Fabric Not Found' }, { key: 'sourcing', label: '📦 Sourcing' },
          { key: 'design_review', label: '🎨 Design Review' }, { key: 'flea_market', label: '🏪 Flea Market' },
          { key: 'approved', label: 'Approved' }, { key: 'added', label: 'In Inventory' }, { key: 'rejected', label: 'Rejected' },
        ].map(f => (
          <button key={f.key} onClick={() => setStatusFilter(f.key)}
            className={`px-4 py-2 rounded-full text-xs font-bold whitespace-nowrap transition-all ${statusFilter === f.key ? 'bg-emerald-pine text-lime-glow shadow-lg' : 'bg-lime-glow text-emerald-pine border-2 border-lime-glow'}`}>
            {f.label} {f.key !== 'all' ? `(${counts[f.key] || 0})` : `(${counts.all})`}
          </button>
        ))}
      </div>

      {/* Sample Cards */}
      {loading ? (
        <div className="flex justify-center py-12 text-gray-400">Loading samples...</div>
      ) : (
        <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6 gap-3 p-2">
          {filteredSamples.map(sample => {
            const sampleStatus = sample.sample_status || sample.sampleStatus || 'pending'
            const status = STATUS_COLORS[sampleStatus] || STATUS_COLORS.pending
            const StatusIcon = status.icon
            const isFabric = sample.type === 'fabric'
            const ringColor = sampleStatus === 'approved' ? 'ring-2 ring-green-500'
              : sampleStatus === 'rejected' ? 'ring-2 ring-red-500'
              : sampleStatus === 'added' ? 'ring-2 ring-blue-500'
              : ['fabric_not_found', 'sourcing', 'design_review', 'flea_market'].includes(sampleStatus) ? 'ring-2 ring-orange-400'
              : 'ring-2 ring-yellow-400'
            const imgUrl = sample.image_url || sample.imageUrl

            return (
              <div key={sample.id}
                className={`relative aspect-[3/4] rounded-2xl overflow-hidden shadow-md bg-gray-800 cursor-pointer hover:shadow-xl hover:scale-[1.02] transition-all ${ringColor}`}
                onClick={() => setViewSample(sample)}>
                {imgUrl ? <img loading="lazy" src={imgUrl} alt={sample.name} className="w-full h-full object-cover" />
                  : <div className="w-full h-full flex items-center justify-center bg-gradient-to-br from-gray-700 to-gray-900">
                    <span className="text-4xl font-bold text-gray-500">{(sample.name || '??').substring(0, 2).toUpperCase()}</span>
                  </div>}
                <div className="absolute bottom-0 w-full bg-gradient-to-t from-black/90 to-transparent p-2.5 pt-6">
                  <h4 className="text-white font-bold text-xs lg:text-sm truncate">{sample.name}</h4>
                  <p className="text-[10px] text-gray-300 font-semibold">
                    {isFabric ? '🧵 Fabric' : '👗 Outfit'}
                    {(sample.vendor_name || sample.vendorName) && ` • ${sample.vendor_name || sample.vendorName}`}
                    {isTailorSample(sample) && ` • ✂️ ${sample.tailorName || 'Tailor Floor'}`}
                  </p>
                  <div className="flex flex-wrap gap-x-2 mt-0.5 text-[10px] text-gray-300">
                    {isFabric && (sample.total_length || sample.totalLength) && <span>{sample.total_length || sample.totalLength} {sample.unit || 'm'}</span>}
                    {!hideCosts && isFabric && (sample.cost_per_meter || sample.costPerMeter) && <span>₹{parseFloat(String(sample.cost_per_meter || sample.costPerMeter)).toFixed(0)}/m</span>}
                    {!isFabric && (sample.selling_price || sample.sellingPrice) && <span>₹{parseFloat(String(sample.selling_price || sample.sellingPrice)).toFixed(0)}</span>}
                    {!isFabric && (sample.stock_breakdown || sample.stockBreakdown) && (
                      <span>{Object.values((sample.stock_breakdown || sample.stockBreakdown) as Record<string, number | string>).reduce<number>((a, b) => a + (parseInt(String(b)) || 0), 0)} pcs</span>
                    )}
                  </div>
                  <div className="flex gap-1.5 mt-1.5" onClick={e => e.stopPropagation()}>
                    {(['pending', 'fabric_not_found', 'sourcing', 'design_review', 'flea_market'].includes(sampleStatus)) && canManage && (
                      <>
                        <button onClick={() => handleApproveSample(sample)}
                          className="flex items-center gap-0.5 px-2 py-1 bg-green-600 text-white rounded-lg text-[9px] font-bold hover:bg-green-500 active:scale-95">
                          <Check className="w-3 h-3" /> Approve
                        </button>
                        <button onClick={() => setViewSample(sample)}
                          className="flex items-center gap-0.5 px-2 py-1 bg-red-600 text-white rounded-lg text-[9px] font-bold hover:bg-red-500 active:scale-95">
                          <X className="w-3 h-3" /> Reject
                        </button>
                      </>
                    )}
                    {sampleStatus === 'approved' && canManage && (
                      <button onClick={() => setViewSample(sample)}
                        className="flex items-center gap-0.5 px-2 py-1 bg-gradient-to-r from-lime-400 to-emerald-400 text-emerald-pine rounded-lg text-[9px] font-bold active:scale-95">
                        <ArrowRight className="w-3 h-3" /> Add
                      </button>
                    )}
                    {sampleStatus === 'rejected' && canManage && (
                      <button onClick={() => handleDeleteSample(sample)}
                        className="flex items-center gap-0.5 px-2 py-1 bg-gray-700 text-gray-300 rounded-lg text-[9px] font-bold active:scale-95">
                        <X className="w-3 h-3" /> Delete
                      </button>
                    )}
                  </div>
                </div>
                <div className={`absolute top-2 right-2 flex items-center gap-0.5 px-2 py-0.5 rounded-full text-[9px] font-bold ${status.bg} ${status.text}`}>
                  <StatusIcon className="w-3 h-3" />
                  {status.label}
                </div>
                <div className="absolute top-2 left-2 bg-black/60 text-white text-[9px] font-bold px-2 py-0.5 rounded-full">
                  {isFabric ? '🧵' : '👗'}
                </div>
              </div>
            )
          })}
        </div>
      )}

      {!loading && filteredSamples.length === 0 && (
        <div className="text-center py-12">
          <div className="text-5xl mb-3">🧪</div>
          <p className="text-gray-400 font-semibold">
            {searchTerm ? `No samples match "${searchTerm}"` : statusFilter !== 'all' ? `No ${statusFilter} samples` : 'No samples yet'}
          </p>
          <p className="text-gray-500 text-sm mt-1">Add a sample to get started</p>
        </div>
      )}

      {/* Modals */}
      <AddSampleModal
        visible={showAddModal}
        onClose={() => setShowAddModal(false)}
        onDataChanged={loadSamples}
        userProfile={userProfile}
        vendors={vendors}
      />
      <SampleDetailModal
        sample={viewSample ? (sampleItems.find(s => s.id === viewSample.id) ?? viewSample) : null}
        onClose={() => setViewSample(null)}
        onApproveSample={handleApproveSample}
        onRejectSample={handleRejectSample}
        onAddToInventory={handleAddToInventory}
        onDeleteSample={handleDeleteSample}
        onUpdateSampleStatus={handleUpdateSampleStatus}
        onEditSample={handleEditSample}
        userRole={userProfile?.role || 'admin'}
      />
    </div>
  )
}
