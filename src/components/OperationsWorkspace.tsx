'use client'

import { useCallback, useEffect, useState, type ComponentProps } from 'react'
import HardRefreshButton from './HardRefreshButton'
import { useAuth } from '@/context/AuthProvider'
import { supabase } from '@/lib/supabase'
import Inventory from './Inventory'
import Orders from './Orders'
import Customers from './Customers'
import AddItem from './AddItem'
import OfflineStore from './OfflineStore'
import FBADashboard from './FBADashboard'
import OnlineSkuMaster from './OnlineSkuMaster'
import ShippingStats from './ShippingStats'
import StockHistory from './StockHistory'
import Samples from './Samples'
import TailorFloorDashboard from './readymade/TailorFloorDashboard'
import TabBoundary from './TabBoundary'

type Profile = NonNullable<ReturnType<typeof useAuth>['userProfile']>
type OperationalOrder = NonNullable<ComponentProps<typeof Orders>['allOrders']>[number]
  & NonNullable<ComponentProps<typeof Inventory>['allOrders']>[number]
  & NonNullable<ComponentProps<typeof Customers>['allOrders']>[number]
const navigation = [
  ['home', 'Operations Home'], ['inventory', 'Inventory'], ['orders', 'Orders'],
  ['customers', 'Customers'], ['sku', 'SKU Master'], ['shipping', 'Shipping'],
  ['history', 'Stock History'], ['production', 'Production'], ['samples', 'Samples'], ['vendors', 'Vendors'],
] as const
type Tab = typeof navigation[number][0] | 'add'

function VendorContacts() {
  const [vendors, setVendors] = useState<{ id: string; name: string; phone?: string; email?: string; address?: string }[]>([])
  const [editing, setEditing] = useState<{ id: string; name: string; phone: string; email: string; address: string } | null>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const load = useCallback(async () => {
    const result = await supabase.from('vendors').select('id,name,phone,email,address').order('name')
    if (result.error) { setError(result.error.message); return }
    setVendors(result.data || [])
  }, [])
  useEffect(() => { void load() }, [load])
  return <section className="space-y-4">
    <h2 className="text-xl font-bold">Vendor contacts</h2>
    <p className="text-sm text-gray-400">Contact details are available here. Purchase invoices and supplier payment amounts remain administrator-only.</p>
    {error && <p role="alert" className="text-red-300">{error}</p>}
    <button className="min-h-11 rounded-xl bg-lime-400 px-4 font-bold text-emerald-950" onClick={() => setEditing({ id: '', name: '', phone: '', email: '', address: '' })}>Add vendor</button>
    {editing && <form className="space-y-3 rounded-xl border border-gray-700 p-4" onSubmit={async event => {
      event.preventDefault(); setBusy(true); setError('')
      const { id, ...fields } = editing
      const result = id ? await supabase.from('vendors').update(fields).eq('id', id) : await supabase.from('vendors').insert({ id: crypto.randomUUID(), ...fields })
      setBusy(false)
      if (result.error) { setError(result.error.message); return }
      setEditing(null); await load()
    }}>
      {(['name', 'phone', 'email', 'address'] as const).map(field => <label key={field} className="block text-sm capitalize">{field}
        <input aria-label={`Vendor ${field}`} required={field === 'name'} disabled={busy} className="mt-1 min-h-11 w-full rounded-lg bg-gray-800 px-3" value={editing[field]} onChange={event => setEditing({ ...editing, [field]: event.target.value })} />
      </label>)}
      <button disabled={busy} className="min-h-11 rounded-lg bg-lime-400 px-4 font-bold text-emerald-950">Save vendor</button>
      <button disabled={busy} type="button" className="min-h-11 px-4" onClick={() => setEditing(null)}>Cancel</button>
    </form>}
    <div className="grid gap-3 sm:grid-cols-2">{vendors.map(vendor => <article key={vendor.id} className="rounded-xl border border-gray-700 p-4">
      <h3 className="font-bold">{vendor.name}</h3><p>{vendor.phone}</p><p>{vendor.email}</p><p className="text-sm text-gray-400">{vendor.address}</p>
      <button className="min-h-11 text-lime-300" onClick={() => setEditing({ id: vendor.id, name: vendor.name, phone: vendor.phone || '', email: vendor.email || '', address: vendor.address || '' })}>Edit vendor</button>
    </article>)}</div>
  </section>
}

export default function OperationsWorkspace({ profile }: { profile: Profile }) {
  const { logout } = useAuth()
  const [workspace, setWorkspace] = useState<'online' | 'offline' | 'fba'>('online')
  const [tab, setTab] = useState<Tab>('home')
  const [inventory, setInventory] = useState<NonNullable<ComponentProps<typeof Inventory>['inventoryItems']>>([])
  const [orders, setOrders] = useState<OperationalOrder[]>([])
  const [batches, setBatches] = useState<NonNullable<ComponentProps<typeof Orders>['productionBatches']>>([])
  const [vendors, setVendors] = useState<NonNullable<ComponentProps<typeof AddItem>['vendors']>>([])
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(true)
  const [pendingProduction, setPendingProduction] = useState(false)
  const load = useCallback(async () => {
    setLoading(true); setError('')
    const results = await Promise.all([
      supabase.from('fabrics').select('id,name,type,productCategory,sellingPrice,stockBreakdown,currentLength,lengthRequiredPerOutfit,parentFabricId,reorderPoint,vendorId,vendorName,fabricId,barcodeData,manualSoldCount,outfitId,source,notes,createdAt,location,sku,unit,websiteProductName,fromSample,sampleId,purchaseDate,updatedAt,currentOrderStatus,totalLength,createdBy').order('name'),
      supabase.from('production_orders').select('*').order('created_at', { ascending: false }).limit(5000),
      supabase.from('production_batches').select('*'),
      supabase.from('vendors').select('id,name,phone'),
    ])
    const failed = results.find(result => result.error)
    if (failed?.error) setError(`Operations could not refresh: ${failed.error.message}`)
    else {
      setInventory(results[0].data || []); setOrders(results[1].data || [])
      setBatches(results[2].data || []); setVendors(results[3].data || [])
    }
    setLoading(false)
  }, [])
  useEffect(() => { void load() }, [load])
  const navigate = (next: Tab) => {
    if (pendingProduction) { setError('Retry the pending production save before leaving this view.'); return }
    setTab(next)
  }
  const changeWorkspace = (next: typeof workspace) => {
    if (pendingProduction) { setError('Retry the pending production save before switching workspaces.'); return }
    setWorkspace(next)
  }
  if (workspace === 'offline') return <OfflineStore userProfile={profile} onExit={() => changeWorkspace('online')} onOpenReadymades={() => changeWorkspace('online')} />
  const pendingOrders = orders.filter(order => !['Cancelled', 'Returned', 'Delivered', 'Order Shipped (Completed)'].includes(String(order.status))).length
  return <div className="min-h-screen bg-gray-950 pb-10 text-white">
    <header className="sticky top-0 z-30 space-y-3 border-b border-emerald-800 bg-emerald-950 p-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div><h1 className="text-xl font-bold">Poshakh Operations</h1><p className="text-sm text-emerald-200">{profile.name} · Operations manager</p></div>
        <div className="flex flex-wrap gap-2"><HardRefreshButton /><a href="/scan" className="min-h-11 rounded-xl border border-emerald-600 px-4 py-2.5">Scan</a><button className="min-h-11 px-4" onClick={() => void logout()}>Sign out</button></div>
      </div>
      <nav aria-label="Operations workspaces" className="flex flex-wrap gap-2">{(['online', 'offline', 'fba'] as const).map(mode => <button key={mode} aria-pressed={workspace === mode} onClick={() => changeWorkspace(mode)} className={`min-h-11 rounded-xl px-4 font-bold ${workspace === mode ? 'bg-lime-400 text-emerald-950' : 'bg-emerald-900'}`}>{mode === 'online' ? 'Online / Readymades' : mode === 'offline' ? 'Offline FC + BR' : 'Amazon FBA'}</button>)}</nav>
      <p className="text-xs text-emerald-200">Selling prices and bill amounts are available. Costs and profits are restricted outside Tailor Floor.</p>
    </header>
    {workspace === 'online' && <nav aria-label="Operations navigation" className="flex gap-2 overflow-x-auto border-b border-gray-800 p-3">{navigation.map(([id, title]) => <button key={id} aria-current={tab === id ? 'page' : undefined} onClick={() => navigate(id)} className={`min-h-11 shrink-0 rounded-xl px-4 text-sm font-bold ${tab === id ? 'bg-lime-400 text-emerald-950' : 'bg-gray-800'}`}>{title}</button>)}</nav>}
    <main className="mx-auto max-w-7xl space-y-4 p-4">
      <div className="flex items-center justify-between"><p role="status" className="text-sm text-gray-400">{loading ? 'Refreshing operations...' : ''}</p><button onClick={() => void load()} disabled={loading} className="min-h-11 rounded-xl border border-gray-700 px-4 disabled:opacity-40">Refresh</button></div>
      {error && <p role="alert" className="rounded-xl border border-red-800 bg-red-950 p-3 text-red-200">{error}</p>}
      {workspace === 'fba' ? <TabBoundary label="FBA"><FBADashboard userProfile={profile} /></TabBoundary> : <>
        {tab === 'home' && <section className="space-y-4"><h2 className="text-2xl font-bold">Operations Home</h2><div className="grid gap-3 sm:grid-cols-3">
          {[['Catalogue products', inventory.length], ['Pending online orders', pendingOrders], ['Production batches', batches.length]].map(([title, count]) => <article key={title} className="rounded-xl border border-emerald-800 bg-emerald-950 p-5"><p className="text-sm text-emerald-200">{title}</p><strong className="text-3xl">{count}</strong></article>)}
        </div><p className="text-gray-400">Use the workspace buttons for Online, FC/BR and FBA. Store employee views and permissions have not been changed.</p></section>}
        {tab === 'inventory' && <TabBoundary label="Inventory"><Inventory inventoryItems={inventory} allOrders={orders} vendors={vendors} hideCosts canCreateProductTypes onDataChanged={load} onAddClick={() => navigate('add')} /></TabBoundary>}
        {tab === 'add' && <TabBoundary label="Add product"><AddItem userProfile={profile} vendors={vendors} hideCosts onSuccess={() => { setTab('inventory'); void load() }} onDataChanged={load} /></TabBoundary>}
        {tab === 'orders' && <TabBoundary label="Orders"><Orders allOrders={orders} inventoryItems={inventory} productionBatches={batches} userProfile={profile} onDataChanged={load} /></TabBoundary>}
        {tab === 'customers' && <TabBoundary label="Customers"><Customers allOrders={orders} inventoryItems={inventory} onDataChanged={load} /></TabBoundary>}
        {tab === 'sku' && <TabBoundary label="SKU Master"><OnlineSkuMaster onDataChanged={load} /></TabBoundary>}
        {tab === 'shipping' && <TabBoundary label="Shipping"><ShippingStats /></TabBoundary>}
        {tab === 'history' && <TabBoundary label="Stock History"><StockHistory /></TabBoundary>}
        {tab === 'samples' && <TabBoundary label="Samples"><Samples userProfile={profile} vendors={vendors} /></TabBoundary>}
        {tab === 'production' && <TabBoundary label="Production"><TailorFloorDashboard inventoryItems={inventory} allOrders={orders} userProfile={profile} onPendingSaveChange={setPendingProduction} /></TabBoundary>}
        {tab === 'vendors' && <TabBoundary label="Vendors"><VendorContacts /></TabBoundary>}
      </>}
    </main>
  </div>
}
