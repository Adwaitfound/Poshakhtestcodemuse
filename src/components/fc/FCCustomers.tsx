'use client'
import React, { useState, useMemo } from 'react'
import { orderStitchingStatus } from '@/lib/stitching-quality'
import CustomerWorkspace from './CustomerWorkspace'
import CustomerMergeDialog from './CustomerMergeDialog'

const g = (o:any, ...keys:string[]) => { for (const k of keys) if (o?.[k] !== undefined && o?.[k] !== null) return o[k]; return undefined }

const F = 'min-w-0 w-full bg-emerald-950/60 border border-emerald-700/40 text-white rounded-xl px-3 py-2.5 text-sm focus:outline-none focus:border-lime-400 placeholder-emerald-400'
const COMMON_FIELDS = ['Bust', 'Waist', 'Hip', 'Shoulder', 'Sleeve Length']

function customerLocation(customer: any, field: string): string {
    const address = customer.address && typeof customer.address === 'object' ? customer.address : {}
    if (field === 'store') return customer.createdFromStore === 'br' ? 'BR' : 'FC'
    if (field === 'city') return String(customer.city || address.city || '').trim()
    if (field === 'state') return String(customer.state || customer.province || address.state || address.province || '').trim()
    return String(customer.postcode || customer.zip || customer.pincode || address.zip || address.postcode || '').trim()
}

function customerAddress(customer: any): string {
    const address = customer.address
    if (typeof address === 'string') return [address, customerLocation(customer, 'city'), customerLocation(customer, 'state'), customerLocation(customer, 'postcode'), customer.country].filter(Boolean).join(', ')
    return [address?.address1 || address?.line1, address?.address2 || address?.line2, customerLocation(customer, 'city'), customerLocation(customer, 'state'), customerLocation(customer, 'postcode'), customer.country || address?.country].filter(Boolean).join(', ')
}

export default function FCCustomers({ customers, orders, fabricSales = [], onAddCustomer, onUpdateCustomer, onRefresh, canEdit = true, canLink = false, canMerge = false, canSeeRevenue = true, onStartBill, onOpenOrder }: any) {
    const [search, setSearch] = useState('')
    const [showAdd, setShowAdd] = useState(false)
    const [showMerge, setShowMerge] = useState(false)
    const [viewCustomer, setViewCustomer] = useState<any>(null)
    const [form, setForm] = useState({ name: '', phone: '', measurements: {} })
    const [saving, setSaving] = useState(false)
    const [addError, setAddError] = useState('')
    const [duplicatePhone, setDuplicatePhone] = useState(false)
    const [acknowledgeDuplicatePhone, setAcknowledgeDuplicatePhone] = useState(false)
    const [sortMode, setSortMode] = useState('customers') // 'customers' | 'fabrics'
    const [expandedFabric, setExpandedFabric] = useState<any>(null)
    const [locationType, setLocationType] = useState('city')
    const [locationFilter, setLocationFilter] = useState('')
    const [customerSort, setCustomerSort] = useState('name')
    const newName = form.name.trim().replace(/\s+/g, ' ').toLowerCase()
    const sameNameCustomers = newName ? customers.filter((customer: { name?: string }) =>
        String(customer.name || '').trim().replace(/\s+/g, ' ').toLowerCase() === newName).slice(0, 5) : []
    const locations = Array.from(new Set<string>(customers.map((customer: any) => customerLocation(customer, locationType).toUpperCase()).filter(Boolean))).sort()

    const filtered = customers.filter((customer: any) => {
        const location = customerLocation(customer, locationType).toUpperCase()
        return (!locationFilter || (locationFilter === '__missing' ? !location : location === locationFilter))
            && [customer.name, customer.phone, customer.email, customerAddress(customer)].some(value => String(value || '').toLowerCase().includes(search.toLowerCase()))
    }).sort((first: any, second: any) => {
        const firstValue = customerSort === 'name' ? first.name : customerLocation(first, customerSort)
        const secondValue = customerSort === 'name' ? second.name : customerLocation(second, customerSort)
        return String(firstValue || '').localeCompare(String(secondValue || ''), undefined, { numeric: true, sensitivity: 'base' }) || String(first.name || '').localeCompare(String(second.name || ''))
    })

    // Group fabric sales by fabricName for "By Fabric" view
    const byFabric = useMemo(() => {
        const map: any = {}
        fabricSales.forEach((s:any) => {
            const key = s.fabricName || 'Unknown'
            if (!map[key]) map[key] = { fabricName: key, sku: s.sku || '', itemType: s.itemType || '', sales: [] }
            map[key].sales.push(s)
        })
        return Object.values(map).sort((a:any, b:any) => b.sales.length - a.sales.length)
    }, [fabricSales])

    const handleAdd = async () => {
        if (!form.name.trim()) return
        setSaving(true)
        setAddError('')
        try {
            await onAddCustomer({ ...form, acknowledgeDuplicatePhone })
            setForm({ name: '', phone: '', measurements: {} })
            setDuplicatePhone(false)
            setAcknowledgeDuplicatePhone(false)
            setShowAdd(false)
        } catch (error) {
            if (error instanceof Error && 'code' in error && error.code === 'duplicate_phone') setDuplicatePhone(true)
            setAddError(error instanceof Error ? error.message : 'Could not add customer')
        } finally {
            setSaving(false)
        }
    }

    return (
        <div>
            <div className="flex flex-wrap justify-between items-center gap-3 mb-4">
                <div><h2 className="text-lg font-bold text-white">Customers</h2><p className="text-xs text-emerald-300">{customers.length.toLocaleString('en-IN')} total customers{sortMode === 'customers' && ` · ${filtered.length.toLocaleString('en-IN')} shown`}</p></div>
                <div className="flex flex-wrap gap-2">{canMerge && <button type="button" onClick={() => setShowMerge(true)} className="min-h-11 rounded-xl border border-emerald-700 px-4 text-xs font-bold text-lime-200">Merge customers</button>}<button
                    onClick={() => { setAddError(''); setDuplicatePhone(false); setAcknowledgeDuplicatePhone(false); setShowAdd(true) }}
                    className="bg-lime-400 text-white text-xs font-bold px-4 py-2.5 rounded-xl hover:bg-lime-300 transition"
                >
                    + Add Customer
                </button></div>
            </div>

            {/* Sort mode pills */}
            <div className="flex gap-2 mb-3">
                {[['customers', '👥 By Customer'], ['fabrics', '🧵 By Fabric']].map(([mode, label]:any) => (
                    <button
                        key={mode}
                        onClick={() => setSortMode(mode as any)}
                        className={`px-4 py-1.5 rounded-xl text-xs font-bold border transition ${
                            sortMode === mode
                                ? 'bg-lime-400 text-white border-lime-400'
                                : 'bg-emerald-900/30 text-lime-300 border-emerald-800/40 hover:border-emerald-600'
                        }`}
                    >
                        {label}
                    </button>
                ))}
            </div>

            {sortMode === 'customers' && <div className="mb-3 grid grid-cols-1 gap-2 sm:grid-cols-3">
                <label className="text-xs text-emerald-300">Location type<select aria-label="Customer location type" value={locationType} onChange={event => { setLocationType(event.target.value); setLocationFilter('') }} className={`${F} mt-1`}><option value="city">City</option><option value="state">State</option><option value="postcode">Postcode</option><option value="store">Store</option></select></label>
                <label className="text-xs text-emerald-300">Location<select aria-label="Customer location" value={locationFilter} onChange={event => setLocationFilter(event.target.value)} className={`${F} mt-1`}><option value="">All locations</option>{locations.map(location => <option key={location} value={location}>{location}</option>)}<option value="__missing">Location not provided</option></select></label>
                <label className="text-xs text-emerald-300">Sort by<select aria-label="Sort customers" value={customerSort} onChange={event => setCustomerSort(event.target.value)} className={`${F} mt-1`}><option value="name">Name</option><option value="city">City</option><option value="state">State</option><option value="postcode">Postcode</option><option value="store">Store</option></select></label>
            </div>}
            <input
                value={search}
                onChange={e => setSearch(e.target.value)}
                placeholder={sortMode === 'fabrics' ? 'Search fabric name...' : 'Search by name, email or phone...'}
                className={`${F} mb-4`}
            />

            {/* ── BY FABRIC VIEW ── */}
            {sortMode === 'fabrics' && (
                <div className="space-y-2">
                    {byFabric.filter((f:any) =>
                        !search || f.fabricName.toLowerCase().includes(search.toLowerCase())
                    ).length === 0 ? (
                        <div className="text-center py-16 text-emerald-400 text-sm">No fabric sales found.</div>
                    ) : byFabric.filter((f:any) =>
                        !search || f.fabricName.toLowerCase().includes(search.toLowerCase())
                    ).map((f:any) => {
                        const totalMetres = f.sales.reduce((s:any, x:any) => s + (parseFloat(x.metres) || parseFloat(x.quantity) || 0), 0)
                        const totalAmt = f.sales.reduce((s:any, x:any) => s + (parseFloat(x.totalAmount) || 0), 0)
                        const uniqueCustomers = [...new Set(f.sales.map((x:any) => x.customerName || 'Unknown'))]
                        const isExp = expandedFabric === f.fabricName
                        return (
                            <div key={f.fabricName} className="bg-emerald-900/20 border border-emerald-800/30 rounded-2xl overflow-hidden">
                                <button
                                    onClick={() => setExpandedFabric(isExp ? null : f.fabricName)}
                                    className="w-full p-4 flex justify-between items-center text-left hover:bg-emerald-800/20 transition"
                                >
                                    <div>
                                        <p className="font-bold text-white">{f.fabricName}</p>
                                        {f.sku && <p className="text-xs text-lime-300 mt-0.5">SKU: {f.sku}</p>}
                                        <p className="text-xs text-lime-300 mt-1">
                                            {uniqueCustomers.length} {uniqueCustomers.length === 1 ? 'customer' : 'customers'} bought this
                                        </p>
                                    </div>
                                    <div className="text-right">
                                        <p className="text-sm font-bold text-emerald-400">{totalMetres.toFixed(1)} m</p>
                                        {canSeeRevenue && <p className="text-xs text-lime-300">₹{totalAmt.toLocaleString('en-IN')}</p>}
                                        <p className="text-[10px] text-emerald-400 mt-1">{isExp ? '▲ Less' : '▼ More'}</p>
                                    </div>
                                </button>
                                {isExp && (
                                    <div className="px-4 pb-4 space-y-2 border-t border-emerald-800/30 pt-3">
                                        {f.sales.map((sale:any, i:any) => (
                                            <div key={i} className="flex justify-between items-center bg-emerald-950/50 rounded-xl p-3">
                                                <div>
                                                    <p className="text-sm text-white font-medium">{sale.customerName || 'Unknown'}</p>
                                                    <p className="text-xs text-lime-300">
                                                        {sale.createdAt
                                                            ? new Date(sale.createdAt).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: '2-digit' })
                                                            : ''}
                                                        {' • '}{sale.paymentMode || ''}
                                                    </p>
                                                </div>
                                                <div className="text-right">
                                                    <p className="text-sm font-bold text-white">{parseFloat(sale.metres || sale.quantity || 0).toFixed(1)} m</p>
                                                    <p className="text-xs text-emerald-400">₹{parseFloat(sale.totalAmount || 0).toLocaleString('en-IN')}</p>
                                                </div>
                                            </div>
                                        ))}
                                    </div>
                                )}
                            </div>
                        )
                    })}
                </div>
            )}

            {/* ── BY CUSTOMER VIEW ── */}
            {sortMode === 'customers' && (
            <>
            {filtered.length === 0 ? (
                <div className="text-center py-16 text-emerald-400 text-sm">
                    {search ? 'No customers found.' : 'No customers yet.'}
                </div>
            ) : (
                <div className="space-y-2">
                    {filtered.map((c:any) => {
                        const custOrders = orders.filter((o:any) => o.status !== 'Cancelled' && o.customerId === c.id)
                        const active = custOrders.filter((o:any) => o.status !== 'Delivered').length
                        const totalSpent = custOrders.reduce((s:any, o:any) => s + (parseFloat(o.totalBill) || 0), 0)
                        const outstanding = custOrders.reduce((s:any, o:any) => s + (parseFloat(o.balanceDue) || 0), 0)
                        const custFabSales = fabricSales.filter((s:any) => s.customerId === c.id)
                        const storeTags = Array.isArray(c.storeTags) ? c.storeTags : []
                        const originLabel = c.createdFromStore === 'br' ? 'BR' : 'FC'
                        return (
                            <button
                                key={c.id}
                                onClick={() => setViewCustomer(c)}
                                className={`w-full border rounded-2xl p-4 flex justify-between items-start transition text-left ${
                                    c.isVIP
                                        ? 'bg-yellow-900/20 border-yellow-700/40 hover:border-yellow-500/60'
                                        : 'bg-emerald-900/20 border-emerald-800/30 hover:border-emerald-600/50'
                                }`}
                            >
                                <div className="flex-1 min-w-0 pr-2">
                                    <div className="flex min-w-0 flex-wrap items-center gap-2">
                                        <p className="min-w-0 break-all font-bold text-white">{c.name}</p>
                                        {c.isVIP && <span className="text-xs bg-yellow-500/20 text-yellow-300 px-1.5 py-0.5 rounded-full border border-yellow-600/30 font-bold">⭐ VIP</span>}
                                    </div>
                                    <p className="mt-1 text-xs font-bold text-sky-200">{originLabel}</p>
                                    {storeTags.length > 0 && <div className="mt-1 flex flex-wrap gap-1"><span className="text-[10px] text-emerald-300">Used at:</span>{storeTags.map((store: string) => <span key={store} className="rounded-md border border-sky-700/40 bg-sky-950/40 px-1.5 py-0.5 text-[9px] font-bold uppercase text-sky-200">{store === 'fc' ? 'Poshakh FC' : store === 'br' ? 'Poshakh BR' : store}</span>)}</div>}
                                    {c.phone && <p className="text-xs text-lime-300 mt-0.5">{c.phone}</p>}
                                    {c.email && <p className="break-all text-xs text-emerald-300 mt-0.5">{c.email}</p>}
                                    {customerAddress(c) && <p className="break-words text-xs text-emerald-200 mt-1">{customerAddress(c)}</p>}
                                    {c.birthday && <p className="text-xs text-pink-400 mt-0.5">🎂 {new Date(c.birthday + 'T00:00:00').toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })}</p>}
                                    {Object.values(c.measurements || {}).some((v:any) => v) && (
                                        <p className="text-xs text-emerald-300 mt-0.5">📏 Measurements saved</p>
                                    )}
                                    {custFabSales.length > 0 && (
                                        <div className="flex flex-wrap gap-1 mt-1.5">
                                            {custFabSales.slice(0, 3).map((s:any, i:any) => (
                                                <span key={i} className="text-[10px] bg-emerald-900/40 text-emerald-300 border border-emerald-700/40 px-2 py-0.5 rounded-full">
                                                    🧵 {s.fabricName} {parseFloat(s.metres || s.quantity || 0).toFixed(1)}m
                                                </span>
                                            ))}
                                            {custFabSales.length > 3 && (
                                                <span className="text-[10px] text-emerald-300">+{custFabSales.length - 3} more</span>
                                            )}
                                        </div>
                                    )}
                                </div>
                                <div className="text-right flex-shrink-0">
                                    <p className="text-xs text-lime-300">{custOrders.length} orders</p>
                                    {active > 0 && <p className="text-xs text-lime-200 font-bold">{active} active</p>}
                                    {outstanding > 0 && <p className="text-xs text-orange-400 font-bold">₹{outstanding.toLocaleString('en-IN')} due</p>}
                                    {canSeeRevenue && outstanding === 0 && totalSpent > 0 && <p className="text-xs text-emerald-300">₹{totalSpent.toLocaleString('en-IN')}</p>}
                                </div>
                            </button>
                        )
                    })}
                </div>
            )}
            </>
            )}

            {/* Add Customer Modal */}
            {showAdd && (
                <div className="fixed inset-0 z-50 bg-black/85 flex items-end sm:items-center justify-center px-4 pb-4 pt-16">
                    <div className="bg-gray-900 border border-emerald-800/40 rounded-3xl w-full max-w-md max-h-full overflow-y-auto p-5">
                        <div className="flex justify-between items-center mb-5">
                            <h3 className="font-bold text-white">New Customer</h3>
                            <button onClick={() => setShowAdd(false)} className="text-lime-300 text-2xl leading-none">×</button>
                        </div>
                        <div className="space-y-3">
                            {addError && <p role="alert" className="text-xs text-red-200">{addError}</p>}
                            <input
                                aria-label="New customer name"
                                value={form.name}
                                onChange={e => { setForm(p => ({ ...p, name: e.target.value })); setAcknowledgeDuplicatePhone(false) }}
                                placeholder="Full name *"
                                className={F}
                                autoFocus
                            />
                            {sameNameCustomers.length > 0 && <div role="status" className="space-y-2 rounded-xl border border-amber-700 bg-amber-950/30 p-3 text-xs text-amber-200">
                                <p>A customer with this name already exists, ignoring capital letters. Verify the phone before creating another profile.</p>
                                {sameNameCustomers.map((customer: { id: string; name: string; phone?: string }) => <button key={customer.id} type="button" onClick={() => { setShowAdd(false); setViewCustomer(customer) }} className="block min-h-11 w-full rounded-lg border border-amber-800 px-3 text-left">{customer.name} · {customer.phone || 'No phone'} · ID {customer.id.slice(-8)}</button>)}
                            </div>}
                            <input
                                value={form.phone}
                                onChange={e => { setForm(p => ({ ...p, phone: e.target.value })); setDuplicatePhone(false); setAcknowledgeDuplicatePhone(false) }}
                                placeholder="Phone number"
                                className={F}
                                type="tel"
                            />
                            {duplicatePhone && <label className="flex min-h-11 items-center gap-2 rounded-lg border border-amber-700 p-3 text-xs text-amber-200">
                                <input type="checkbox" checked={acknowledgeDuplicatePhone} onChange={e => setAcknowledgeDuplicatePhone(e.target.checked)} />
                                I verified this is a different customer sharing this phone. Keep separate profiles; do not merge. Otherwise use the existing customer.
                            </label>}
                            <p className="text-xs text-lime-300 pt-2">Measurements (optional, in inches)</p>
                            <div className="grid grid-cols-2 gap-2">
                                {COMMON_FIELDS.map((f:any) => (
                                    <div key={f}>
                                        <label className="text-[10px] text-emerald-300 mb-1 block">{f}"</label>
                                        <input
                                            type="number"
                                            step="0.5"
                                            value={form.measurements[f] || ''}
                                            onChange={e => setForm(p => ({ ...p, measurements: { ...p.measurements, [f]: e.target.value } }))}
                                            className={F}
                                            placeholder="0"
                                        />
                                    </div>
                                ))}
                            </div>
                            <button
                                onClick={handleAdd}
                                disabled={saving || !form.name.trim()}
                                className="w-full py-3 bg-lime-400 text-white font-bold rounded-xl text-sm disabled:opacity-50 mt-2"
                            >
                                {saving ? 'Saving...' : 'Add Customer'}
                            </button>
                        </div>
                    </div>
                </div>
            )}

            {/* Customer Detail Modal */}
            {showMerge && <CustomerMergeDialog customers={customers} onClose={() => setShowMerge(false)} onMerged={async () => {
                if (await onRefresh(true) !== true) throw new Error('Customer list refresh failed')
            }} />}
            {viewCustomer && (
                <CustomerWorkspace
                    key={viewCustomer.id}
                    customer={viewCustomer}
                    orders={orders}
                    unlinkedOrders={orders.filter((order: { customerId?: string }) => !order.customerId)}
                    canEdit={canEdit}
                    canLink={canLink}
                    onRefresh={onRefresh}
                    onStartBill={onStartBill}
                    onOpenOrder={onOpenOrder}
                    onClose={() => setViewCustomer(null)}
                />
            )}
        </div>
    )
}

function CustomerModal({ customer, orders, fabricSales = [], onClose, onUpdate }: any) {
    const [editingMeasurements, setEditingMeasurements] = useState(false)
    const [draftM, setDraftM] = useState(customer.measurements || {})
    const [saving, setSaving] = useState(false)
    const [birthday, setBirthday] = useState(customer.birthday || '')
    const [editingBirthday, setEditingBirthday] = useState(false)
    const [originError, setOriginError] = useState('')

    const billableOrders = orders.filter((order:any)=>order.status!=='Cancelled')
    const active = billableOrders.filter((o:any) => o.status !== 'Delivered')
    const totalSpent = billableOrders.reduce((s:any, o:any) => s + (parseFloat(o.totalBill) || 0), 0)
    const outstanding = billableOrders.reduce((s:any, o:any) => s + (parseFloat(o.balanceDue) || 0), 0)
    const totalCollected = billableOrders.reduce((s:any, o:any) => s + (parseFloat(o.advancePaid) || 0), 0)

    const saveMeasurements = async () => {
        setSaving(true)
        try {
            await onUpdate({ measurements: draftM })
            setEditingMeasurements(false)
        } finally {
            setSaving(false)
        }
    }

    const toggleVIP = async () => {
        setSaving(true)
        try { await onUpdate({ isVIP: !customer.isVIP }) }
        finally { setSaving(false) }
    }

    const saveBirthday = async () => {
        setSaving(true)
        try { await onUpdate({ birthday }); setEditingBirthday(false) }
        finally { setSaving(false) }
    }

    const saveOrigin = async (createdFromStore: string) => {
        setSaving(true)
        setOriginError('')
        try {
            await onUpdate({ createdFromStore })
        } catch (error) {
            setOriginError((error as Error).message || 'Could not save customer branch')
        } finally {
            setSaving(false)
        }
    }

    const allMeasurementFields = ['Bust', 'Waist', 'Hip', 'Shoulder', 'Sleeve Length', 'Blouse Length', 'Kurta Length', 'Salwar Length', 'Trouser Length', 'Neck Depth (F)', 'Neck Depth (B)']

    // Collect QC photos from delivered orders
    const outfitPhotos = orders.flatMap((o:any) => (o.qcImages || []).map((img:any) => ({ img, garment: o.garments?.map((g:any) => g.type).join(' + ') || o.garmentType || 'Order', orderNum: o.orderNumber }))).slice(0, 9)

    return (
        <div className="fixed inset-0 z-50 bg-black/85 overflow-y-auto">
            <div className="min-h-screen px-4 py-8">
                <div className="bg-gray-900 border border-emerald-800/40 rounded-3xl max-w-lg mx-auto overflow-hidden">
                    {/* Header */}
                    <div className="bg-emerald-900/50 px-5 py-4 flex justify-between items-center">
                        <div>
                            <div className="flex items-center gap-2">
                                <p className="font-bold text-white text-lg">{customer.name}</p>
                                {customer.isVIP && <span className="text-xs bg-yellow-500/20 text-yellow-300 px-1.5 py-0.5 rounded-full border border-yellow-600/30">⭐ VIP</span>}
                            </div>
                            <p className="mt-1 text-xs font-bold text-sky-200">{customer.createdFromStore === 'br' ? 'BR' : 'FC'}</p>
                            {customer.phone && <p className="text-lime-300 text-xs">{customer.phone}</p>}
                            {customer.email && <p className="break-all text-emerald-300 text-xs">{customer.email}</p>}
                            {customerAddress(customer) && <p className="mt-2 break-words text-xs text-emerald-200">{customerAddress(customer)}</p>}
                        </div>
                        <div className="flex items-center gap-2">
                            <button
                                onClick={toggleVIP}
                                disabled={saving}
                                className={`text-xs px-2.5 py-1.5 rounded-xl border font-bold transition disabled:opacity-50 ${
                                    customer.isVIP
                                        ? 'bg-yellow-500/20 text-yellow-300 border-yellow-600/30 hover:bg-yellow-500/30'
                                        : 'bg-emerald-800/40 text-lime-300 border-emerald-700/30 hover:bg-emerald-700/40'
                                }`}
                            >
                                {customer.isVIP ? '⭐ VIP' : 'Mark VIP'}
                            </button>
                            <button onClick={onClose} className="w-8 h-8 bg-emerald-800/50 rounded-xl text-lime-200 text-xl flex items-center justify-center hover:bg-emerald-700/50">×</button>
                        </div>
                    </div>

                    <div className="p-5 space-y-5">
                        <div>
                            <p className="mb-2 text-xs font-semibold text-lime-300">Originally added at</p>
                            <div role="group" aria-label="Customer original branch" className="flex gap-2">
                                {['fc', 'br'].map(store => (
                                    <button key={store} type="button" disabled={saving}
                                        aria-pressed={(customer.createdFromStore === 'br' ? 'br' : 'fc') === store}
                                        onClick={() => void saveOrigin(store)}
                                        className={`min-h-11 flex-1 rounded-lg border px-4 text-sm font-bold disabled:opacity-50 ${(customer.createdFromStore === 'br' ? 'br' : 'fc') === store ? 'border-lime-400 bg-lime-400 text-emerald-950' : 'border-emerald-700 text-emerald-200'}`}>
                                        {store.toUpperCase()}
                                    </button>
                                ))}
                            </div>
                            {originError && <p role="alert" className="mt-2 text-xs text-red-300">{originError}</p>}
                        </div>
                        {/* Stats */}
                        <div className="grid grid-cols-2 gap-2">
                            <MiniStat label="Total Orders" value={orders.length} />
                            <MiniStat label="Active" value={active.length} />
                            <MiniStat label="Total Billed" value={`₹${totalSpent.toLocaleString('en-IN')}`} />
                            <MiniStat label="Outstanding" value={`₹${outstanding.toLocaleString('en-IN')}`} highlight={outstanding > 0} />
                        </div>

                        {/* Birthday */}
                        <div className="bg-emerald-900/20 rounded-2xl p-4 border border-emerald-800/30">
                            <div className="flex justify-between items-center mb-1">
                                <p className="text-xs text-lime-300 font-semibold uppercase">🎂 Birthday</p>
                                <button onClick={() => setEditingBirthday((e:any) => !e)} className="text-xs text-lime-300 hover:text-emerald-100">
                                    {editingBirthday ? 'Cancel' : customer.birthday ? '✏️ Edit' : '+ Add'}
                                </button>
                            </div>
                            {editingBirthday ? (
                                <div className="flex gap-2 mt-2">
                                    <input
                                        type="date"
                                        value={birthday}
                                        onChange={e => setBirthday(e.target.value)}
                                        className="flex-1 bg-emerald-950/60 border border-emerald-700/40 text-white rounded-xl px-3 py-2 text-sm focus:outline-none focus:border-lime-400"
                                    />
                                    <button onClick={saveBirthday} disabled={saving} className="bg-lime-400 text-white px-3 py-2 rounded-xl text-sm font-bold disabled:opacity-50">Save</button>
                                </div>
                            ) : (
                                <p className="text-sm text-white">
                                    {customer.birthday
                                        ? new Date(customer.birthday + 'T00:00:00').toLocaleDateString('en-IN', { day: 'numeric', month: 'long' })
                                        : <span className="text-emerald-400 italic">Not set</span>}
                                </p>
                            )}
                        </div>

                        {/* Fabric Purchase History */}
                        {fabricSales.length > 0 && (
                            <div>
                                <p className="text-xs text-lime-300 font-semibold uppercase mb-2">🧵 Fabric Purchases</p>
                                <div className="space-y-2">
                                    {fabricSales.map((s:any, i:any) => (
                                        <div key={i} className="bg-emerald-900/20 border border-emerald-700/30 rounded-xl p-3 flex justify-between items-center">
                                            <div>
                                                <p className="text-sm text-white font-medium">{s.fabricName}</p>
                                                <p className="text-xs text-lime-300">
                                                    {s.sku && `${s.sku} • `}{s.paymentMode || ''}
                                                    {s.createdAt
                                                        ? ` • ${new Date(s.createdAt).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: '2-digit' })}`
                                                        : ''}
                                                </p>
                                            </div>
                                            <div className="text-right">
                                                <p className="text-sm font-bold text-emerald-300">{parseFloat(s.metres || s.quantity || 0).toFixed(1)} m</p>
                                                <p className="text-xs text-lime-300">₹{parseFloat(s.totalAmount || 0).toLocaleString('en-IN')}</p>
                                            </div>
                                        </div>
                                    ))}
                                    <div className="flex justify-between items-center px-1 pt-1">
                                        <p className="text-xs text-emerald-300">{fabricSales.length} purchase{fabricSales.length !== 1 ? 's' : ''}</p>
                                        <p className="text-xs font-bold text-emerald-400">
                                            Total ₹{fabricSales.reduce((s:any, x:any) => s + (parseFloat(x.totalAmount) || 0), 0).toLocaleString('en-IN')}
                                        </p>
                                    </div>
                                </div>
                            </div>
                        )}

                        {/* Measurements */}
                        <div>
                            {customer.latestMeasurementProfile && <p className="mb-2 rounded-lg border border-emerald-700 p-2 text-xs text-emerald-200">
                                Latest staff-confirmed profile: {customer.latestMeasurementProfile.garmentType} · {customer.latestMeasurementProfile.measurementUnit === 'cm' ? 'centimetres' : 'inches'}.
                                New stitching jobs reuse confirmed profiles; general customer edits below do not replace them until reviewed on a stitching order.
                            </p>}
                            {Object.values((customer as { appMeasurementsByGarment?: Record<string, { garmentType: string; measurements: Record<string, string>; measurementUnit: string }> }).appMeasurementsByGarment || {}).map(entry => <p key={entry.garmentType} className="mb-2 rounded-lg border-2 border-amber-400 bg-amber-950/40 p-2 text-xs text-amber-100">
                                <strong>From the Customer App · {entry.garmentType}</strong> (self-measured, {entry.measurementUnit}): {Object.entries(entry.measurements).map(([key, value]) => `${key} ${value}`).join(' · ')}
                            </p>)}
                            <div className="flex justify-between items-center mb-2">
                                <p className="text-xs text-lime-300 font-semibold uppercase">Measurements</p>
                                <button
                                    onClick={() => setEditingMeasurements(!editingMeasurements)}
                                    className="text-xs text-lime-300 hover:text-emerald-100"
                                >
                                    {editingMeasurements ? 'Cancel' : '✏️ Edit'}
                                </button>
                            </div>
                            {!editingMeasurements ? (
                                Object.values(customer.measurements || {}).some((v:any) => v) ? (
                                    <div className="grid grid-cols-3 gap-2">
                                        {Object.entries(customer.measurements || {}).filter(([, v]:any) => v).map(([k, v]:any) => (
                                            <div key={k} className="bg-emerald-900/20 rounded-xl p-2 text-center border border-emerald-800/20">
                                                <p className="text-[9px] text-emerald-300 mb-0.5">{k}</p>
                                                <p className="text-sm font-bold text-white">{v}{customer.measurementUnit === 'cm' ? ' cm' : '"'}</p>
                                            </div>
                                        ))}
                                    </div>
                                ) : (
                                    <p className="text-xs text-emerald-400">No measurements saved yet.</p>
                                )
                            ) : (
                                <div>
                                    <div className="grid grid-cols-2 gap-2 mb-3">
                                        {allMeasurementFields.map((f:any) => (
                                            <div key={f}>
                                                <label className="text-[10px] text-emerald-300 mb-1 block">{f}{customer.measurementUnit === 'cm' ? ' (cm)' : ' (in)'}</label>
                                                <input
                                                    type="number"
                                                    step="0.5"
                                                    value={draftM[f] || ''}
                                                    onChange={e => setDraftM((p:any) => ({ ...p, [f]: e.target.value }))}
                                                    className="w-full bg-emerald-950/60 border border-emerald-700/40 text-white rounded-xl px-3 py-2 text-sm focus:outline-none focus:border-lime-400"
                                                    placeholder="0"
                                                />
                                            </div>
                                        ))}
                                    </div>
                                    <button
                                        onClick={saveMeasurements}
                                        disabled={saving}
                                        className="w-full py-2.5 bg-lime-400 text-white font-bold rounded-xl text-sm disabled:opacity-50"
                                    >
                                        {saving ? 'Saving...' : 'Save Measurements'}
                                    </button>
                                </div>
                            )}
                        </div>

                        {/* Outfit Photos Gallery */}
                        {outfitPhotos.length > 0 && (
                            <div>
                                <p className="text-xs text-lime-300 font-semibold uppercase mb-2">👗 Past Outfit Photos</p>
                                <div className="grid grid-cols-3 gap-2">
                                    {outfitPhotos.map((p:any, i:any) => (
                                        <div key={i} className="relative aspect-square rounded-xl overflow-hidden border border-emerald-700/30">
                                            <img src={p.img} className="w-full h-full object-cover" alt={p.garment} />
                                            <div className="absolute bottom-0 left-0 right-0 bg-black/60 text-[9px] text-white px-1 py-0.5 truncate">{p.garment}</div>
                                        </div>
                                    ))}
                                </div>
                            </div>
                        )}

                        {/* Order History */}
                        {orders.length > 0 && (
                            <div>
                                <p className="text-xs text-lime-300 font-semibold uppercase mb-2">Order History</p>
                                <div className="space-y-2">
                                    {orders.map((o:any) => (
                                        <div key={o.id} className="bg-emerald-900/20 rounded-xl p-3 flex justify-between items-center border border-emerald-800/20">
                                            <div>
                                                <p className="text-sm text-white font-medium">{o.garmentType}</p>
                                                <p className="text-xs text-lime-300">{o.orderNumber} • {o.dueDate ? new Date(o.dueDate).toLocaleDateString('en-IN') : ''}</p>
                                            </div>
                                            <div className="text-right">
                                                <p className={`text-xs font-bold ${o.status === 'Delivered' ? 'text-green-400' : 'text-lime-200'}`}>{o.unifiedCheckout ? orderStitchingStatus(o.status, o.garments) : o.status}</p>
                                                <p className="text-xs text-emerald-300">₹{parseFloat(o.totalBill || 0).toLocaleString('en-IN')}</p>
                                            </div>
                                        </div>
                                    ))}
                                </div>
                            </div>
                        )}
                    </div>
                </div>
            </div>
        </div>
    )
}

function MiniStat({ label, value, highlight }: any) {
    return (
        <div className="bg-emerald-900/20 rounded-xl p-3 text-center border border-emerald-800/20">
            <p className="text-[9px] text-lime-300 uppercase mb-0.5">{label}</p>
            <p className={`text-xs font-bold ${highlight ? 'text-orange-400' : 'text-white'}`}>{value}</p>
        </div>
    )
}
