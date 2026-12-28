/* eslint-disable @typescript-eslint/no-unused-vars */
'use client'

import React, { useState, useEffect } from 'react'
import { supabase } from '@/lib/supabase'
import { Eye, EyeOff, Save, AlertCircle, CheckCircle, Loader, Upload } from 'lucide-react'
import CourierStockSettings from './CourierStockSettings'

// ── Types ────────────────────────────────────────────────
interface SyncLog {
  id: string
  type: string
  status: 'success' | 'partial' | 'error'
  timestamp: Date
  shopifyOrdersSync?: number
  shiprocketShipmentsSync?: number
  shopifyOrdersImported?: number
  shiprocketShipmentsImported?: number
  error?: string
  errors?: string[]
}

interface IntegrationsSettingsProps {
  onImportSuccess?: () => void
}

interface CatalogEntry {
  platform: string
  sku: string
  title: string
  orderCount: number
  totalQty: number
  mappedOutfitId: string | null
  mappedOutfitName: string | null
  unmatchedOrderIds: string[]
}
interface OutfitOption {
  id: string
  name: string | null
  sku: string | null
}

// ── Config key for localStorage ───────────────────────────
const CONFIG_KEY = 'poshakh_integrations_config'
const SYNC_LOGS_KEY = 'poshakh_sync_logs'

// ── Component ────────────────────────────────────────────
export default function IntegrationsSettings({ onImportSuccess = () => {} }: IntegrationsSettingsProps) {
  const [shopifyStore, setShopifyStore] = useState('')
  const [shopifyAccessToken, setShopifyAccessToken] = useState('')
  const [shiprocketApiKey, setShiprocketApiKey] = useState('')
  const [shiprocketApiSecret, setShiprocketApiSecret] = useState('')
  const [showTokens, setShowTokens] = useState(false)
  const [loading, setLoading] = useState(false)
  const [syncLogs, setSyncLogs] = useState<SyncLog[]>([])
  const [lastSyncTime, setLastSyncTime] = useState<Date | null>(null)
  const [message, setMessage] = useState('')
  const [isImporting, setIsImporting] = useState(false)
  const [importProgress, setImportProgress] = useState(0)
  const [importStatus, setImportStatus] = useState('')

  // ── Product Mapping state ─────────────────────────────────
  const [catalogEntries, setCatalogEntries] = useState<CatalogEntry[]>([])
  const [outfitOptions, setOutfitOptions] = useState<OutfitOption[]>([])
  const [catalogLoading, setCatalogLoading] = useState(false)
  const [catalogFilter, setCatalogFilter] = useState<'all' | 'unmapped' | 'mapped'>('unmapped')
  const [platformFilter, setPlatformFilter] = useState<string>('all')
  const [savingKey, setSavingKey] = useState<string | null>(null)
  const [lastSavedKey, setLastSavedKey] = useState<string | null>(null)
  const [pendingOutfit, setPendingOutfit] = useState<Record<string, string>>({})
  const [catalogMsg, setCatalogMsg] = useState('')

  const loadCatalog = async () => {
    setCatalogLoading(true)
    setCatalogMsg('')
    try {
      const res = await fetch('/api/inventory/catalog', { cache: 'no-store' })
      const data = await res.json()
      if (!res.ok) throw new Error(data.error || 'Failed to load catalog')
      setCatalogEntries(data.entries || [])
      setOutfitOptions(data.outfits || [])
    } catch (e) {
      setCatalogMsg((e as Error).message)
    } finally {
      setCatalogLoading(false)
    }
  }

  const saveAlias = async (entry: CatalogEntry, deductStock: boolean) => {
    const key = `${entry.platform}::${entry.sku || `T:${entry.title}`}`
    const outfitId = pendingOutfit[key] || entry.mappedOutfitId
    if (!outfitId) {
      setCatalogMsg('Select an outfit first')
      return
    }
    setSavingKey(key)
    setCatalogMsg('')
    try {
      const res = await fetch('/api/inventory/alias', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          platform: entry.platform,
          sku: entry.sku || undefined,
          title: entry.title || undefined,
          outfitId,
          backfill: true,
          deductStock,
        }),
      })
      const data = await res.json()
      if (!res.ok) throw new Error(data.error || 'Save failed')
      setCatalogMsg(
        `✓ Mapped ${entry.platform} "${entry.sku || entry.title}" → ${data.alias?.outfitName}. ` +
          `Backfilled ${data.matched} orders${deductStock ? `, deducted stock on ${data.deducted}` : ''}.`,
      )
      setLastSavedKey(key)
      setTimeout(() => setLastSavedKey((k) => (k === key ? null : k)), 4000)
      // If user was on "unmapped" filter, switch to "all" so the just-saved row stays visible
      if (catalogFilter === 'unmapped') setCatalogFilter('all')
      await loadCatalog()
    } catch (e) {
      setCatalogMsg((e as Error).message)
    } finally {
      setSavingKey(null)
    }
  }

  useEffect(() => {
    loadConfig()
    loadSyncLogs()
  }, [])

  const loadConfig = () => {
    try {
      const stored = localStorage.getItem(CONFIG_KEY)
      if (stored) {
        const data = JSON.parse(stored)
        setShopifyStore(data.shopifyStore || '')
        setShopifyAccessToken(data.shopifyAccessToken || '')
        setShiprocketApiKey(data.shiprocketApiKey || '')
        setShiprocketApiSecret(data.shiprocketApiSecret || '')
      }
    } catch {
      console.error('Error loading config')
    }
  }

  const loadSyncLogs = () => {
    try {
      const stored = localStorage.getItem(SYNC_LOGS_KEY)
      if (stored) {
        const logs: SyncLog[] = JSON.parse(stored).map((l: SyncLog) => ({
          ...l,
          timestamp: new Date(l.timestamp)
        }))
        setSyncLogs(logs.slice(0, 10))
        if (logs.length > 0) setLastSyncTime(new Date(logs[0].timestamp))
      }
    } catch {
      console.error('Error loading sync logs')
    }
  }

  const addSyncLog = (log: Omit<SyncLog, 'id' | 'timestamp'>) => {
    const newLog: SyncLog = { ...log, id: Date.now().toString(), timestamp: new Date() }
    try {
      const stored = localStorage.getItem(SYNC_LOGS_KEY)
      const existing: SyncLog[] = stored ? JSON.parse(stored) : []
      const updated = [newLog, ...existing].slice(0, 50)
      localStorage.setItem(SYNC_LOGS_KEY, JSON.stringify(updated))
    } catch { /* ignore */ }
    setSyncLogs(prev => [newLog, ...prev].slice(0, 10))
    setLastSyncTime(newLog.timestamp)
  }

  const handleSave = async () => {
    setLoading(true)
    setMessage('')
    try {
      localStorage.setItem(CONFIG_KEY, JSON.stringify({
        shopifyStore,
        shopifyAccessToken,
        shiprocketApiKey,
        shiprocketApiSecret,
        updatedAt: new Date().toISOString()
      }))
      setMessage('Configuration saved successfully!')
      setTimeout(() => setMessage(''), 3000)
    } catch (error) {
      setMessage('Error saving configuration: ' + (error as Error).message)
    } finally {
      setLoading(false)
    }
  }

  // ── CSV Helpers ────────────────────────────────────────
  const extractSizeFromText = (text: string | undefined): string => {
    if (!text) return 'M'
    const sizeMatch = text.match(/([XSML]|XL|XXL|S|M|L|XS)\s*(?:\/|$)/i)
    return sizeMatch ? sizeMatch[1].toUpperCase() : 'M'
  }

  const parseCSVRows = (csvText: string): string[][] => {
    const rows: string[][] = []
    let currentRow: string[] = []
    let currentField = ''
    let insideQuotes = false

    for (let i = 0; i < csvText.length; i++) {
      const char = csvText[i]
      const nextChar = csvText[i + 1]

      if (char === '"') {
        if (insideQuotes && nextChar === '"') {
          currentField += '"'
          i++
        } else {
          insideQuotes = !insideQuotes
        }
      } else if (char === ',' && !insideQuotes) {
        currentRow.push(currentField)
        currentField = ''
      } else if ((char === '\n' || char === '\r') && !insideQuotes) {
        if (char === '\r' && nextChar === '\n') i++
        if (currentField || currentRow.length > 0) {
          currentRow.push(currentField)
          if (currentRow.some(f => f.trim())) rows.push(currentRow)
          currentRow = []
          currentField = ''
        }
      } else {
        currentField += char
      }
    }

    if (currentField || currentRow.length > 0) {
      currentRow.push(currentField)
      if (currentRow.some(f => f.trim())) rows.push(currentRow)
    }

    return rows
  }

  const parseCSV = (csvText: string): { headers: string[]; data: Record<string, string>[] } => {
    const rows = parseCSVRows(csvText)
    if (rows.length === 0) return { headers: [], data: [] }
    const headerFields = rows[0].map(h => h.trim().toLowerCase())
    const data: Record<string, string>[] = []
    for (let i = 1; i < rows.length; i++) {
      const values = rows[i].map(v => v.trim())
      const row: Record<string, string> = {}
      headerFields.forEach((header, idx) => { row[header] = values[idx] || '' })
      data.push(row)
    }
    return { headers: headerFields, data }
  }

  // ── Shopify CSV Import ────────────────────────────────
  const handleShopifyCSVImport = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    if (!file) return

    setIsImporting(true)
    setImportProgress(0)
    setImportStatus('Reading CSV file...')
    setMessage('')

    try {
      const csvText = await file.text()
      setImportProgress(10)
      setImportStatus('Parsing CSV data...')

      const { data } = parseCSV(csvText)
      let importedCount = 0
      const errors: string[] = []
      const totalRows = data.length

      setImportStatus(`Processing ${totalRows} orders...`)

      for (let i = 0; i < data.length; i++) {
        const row = data[i]
        try {
          const orderId = row['name'] || ''
          if (!orderId || !orderId.includes('#')) continue

          const sanitizedId = orderId.replace(/[/\s\\?#[\]@!$&'()*+,;=:^`|<>{}]/g, '_').substring(0, 100)

          const customerName = row['shipping name'] || row['billing name'] || 'Unknown Customer'
          const customerPhone = row['shipping phone'] || row['billing phone'] || ''
          const shippingAddress = row['shipping address1'] || ''
          const billingAddress = row['billing address1'] || ''
          const address = shippingAddress || billingAddress || ''

          const outfitName = row['lineitem name'] || 'Product'
          const size = extractSizeFromText(outfitName)
          const quantity = parseInt(row['lineitem quantity']) || 1
          const lineitemPrice = parseFloat(row['lineitem price']) || 0

          const totalAmount = parseFloat(row['total']) || 0
          const subtotal = parseFloat(row['subtotal']) || 0
          const shippingCost = parseFloat(row['shipping']) || 0
          const discountAmount = parseFloat(row['discount amount']) || 0
          const taxAmount = parseFloat(row['taxes']) || 0

          const paymentMode = row['payment method']?.includes('COD') || row['payment method'] === 'Cash on Delivery (COD)' ? 'COD' : 'Prepaid'

          const orderRow = {
            order_number: `SHOPIFY-CSV-${sanitizedId}`,
            outfit_name: outfitName.trim(),
            size: size || 'M',
            quantity: quantity || 1,
            customer_name: customerName.trim(),
            phone: customerPhone.trim(),
            address: address.trim(),
            platform: 'Shopify',
            selling_price: totalAmount,
            fabric_cost_per_piece: 200,
            stitching_cost_per_piece: 250,
            production_cost_per_piece: 600,
            profit_per_piece: totalAmount - 600,
            status: row['fulfillment status'] === 'fulfilled' ? 'Shipped' : 'Order Placed',
            payment_method: paymentMode,
            notes: row['notes'] || '',
            created_at: new Date().toISOString(),
            source: 'Shopify CSV Import'
          }

          const { error: orderError } = await supabase
            .from('orders')
            .upsert(orderRow, { onConflict: 'order_number' })

          if (orderError) {
            errors.push(`Row ${i + 1}: ${orderError.message}`)
          } else {
            importedCount++

            // Upsert customer
            if (customerPhone || address) {
              try {
                const { data: existing } = await supabase
                  .from('customers')
                  .select('id')
                  .eq('phone', customerPhone)
                  .limit(1)

                const customerData = {
                  name: customerName.trim(),
                  phone: customerPhone.trim(),
                  address: address.trim(),
                  last_order_date: new Date().toISOString(),
                  updated_at: new Date().toISOString()
                }

                if (existing && existing.length > 0) {
                  await supabase.from('customers').update(customerData).eq('id', existing[0].id)
                } else {
                  await supabase.from('customers').insert({ ...customerData, created_at: new Date().toISOString() })
                }
              } catch { /* ignore customer errors */ }
            }
          }

          const progress = 10 + Math.floor((i + 1) / totalRows * 80)
          setImportProgress(progress)
          setImportStatus(`Imported ${importedCount} of ${totalRows} orders...`)
        } catch (error) {
          errors.push(`Row ${i + 1}: ${(error as Error).message}`)
        }
      }

      setImportProgress(95)
      setImportStatus('Saving import log...')

      addSyncLog({
        type: 'shopify_csv_import',
        shopifyOrdersImported: importedCount,
        status: errors.length > 0 ? 'partial' : 'success',
        ...(errors.length > 0 && { errors: errors.slice(0, 5) })
      })

      setImportProgress(100)
      setImportStatus('Complete!')
      setMessage(`✅ Imported ${importedCount} orders from Shopify CSV!`)
      setTimeout(() => { onImportSuccess() }, 1000)
    } catch (error) {
      setMessage('Error importing CSV: ' + (error as Error).message)
    } finally {
      setTimeout(() => {
        setIsImporting(false)
        setImportProgress(0)
        setImportStatus('')
      }, 2000)
      e.target.value = ''
    }
  }

  // ── Shiprocket CSV Import ─────────────────────────────
  const handleShiprocketCSVImport = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    if (!file) return

    setIsImporting(true)
    setImportProgress(0)
    setImportStatus('Reading CSV file...')
    setMessage('')

    try {
      const csvText = await file.text()
      setImportProgress(10)
      setImportStatus('Parsing CSV data...')

      const { data } = parseCSV(csvText)
      let importedCount = 0
      const errors: string[] = []
      const totalRows = data.length

      setImportStatus(`Processing ${totalRows} shipments...`)

      for (let i = 0; i < data.length; i++) {
        const row = data[i]
        try {
          const orderId = row['order id'] || row['shipment id'] || row['id']
          if (!orderId) continue

          // Try to find existing order
          const { data: existing } = await supabase
            .from('orders')
            .select('id')
            .eq('order_number', `SHOPIFY-CSV-${orderId}`)
            .limit(1)

          const trackingId = row['tracking number'] || row['tracking id'] || ''
          const status = row['status'] || row['shipment status'] || ''

          if (existing && existing.length > 0) {
            // Update existing — add any columns that exist
            await supabase
              .from('orders')
              .update({ status: status === 'delivered' ? 'Delivered' : status === 'shipped' ? 'Shipped' : undefined })
              .eq('id', existing[0].id)
          } else {
            // Create new entry for unmatched Shiprocket shipment
            await supabase.from('orders').insert({
              order_number: `SHIPROCKET-CSV-${orderId}`,
              outfit_name: row['product name'] || 'Unknown',
              customer_name: row['customer name'] || row['recipient name'] || '',
              platform: 'Shiprocket',
              status: 'Shipped',
              selling_price: 0,
              production_cost_per_piece: 0,
              profit_per_piece: 0,
              created_at: new Date().toISOString(),
              source: 'Shiprocket CSV Import'
            })
          }

          importedCount++
          const progress = 10 + Math.floor((i + 1) / totalRows * 80)
          setImportProgress(progress)
          setImportStatus(`Imported ${importedCount} of ${totalRows} shipments...`)
        } catch (error) {
          errors.push(`Row error: ${(error as Error).message}`)
        }
      }

      setImportProgress(95)
      setImportStatus('Saving import log...')

      addSyncLog({
        type: 'shiprocket_csv_import',
        shiprocketShipmentsImported: importedCount,
        status: errors.length > 0 ? 'partial' : 'success',
        ...(errors.length > 0 && { errors: errors.slice(0, 5) })
      })

      setImportProgress(100)
      setImportStatus('Complete!')
      setMessage(`✅ Imported ${importedCount} shipments from Shiprocket CSV!`)
    } catch (error) {
      setMessage('Error importing CSV: ' + (error as Error).message)
    } finally {
      setTimeout(() => {
        setIsImporting(false)
        setImportProgress(0)
        setImportStatus('')
      }, 2000)
      e.target.value = ''
    }
  }

  // ── JSX ──────────────────────────────────────────────
  return (
    <div className="p-6 max-w-4xl mx-auto">
      <h1 className="text-3xl font-bold mb-8">Integrations &amp; Sync Settings</h1>

      {/* Message Alert */}
      {message && (
        <div className={`mb-6 p-4 rounded-lg flex items-center gap-2 ${
          message.includes('success') || message.includes('✅')
            ? 'bg-green-50 border border-green-200 text-green-700'
            : 'bg-red-50 border border-red-200 text-red-700'
        }`}>
          {message.includes('success') || message.includes('✅')
            ? <CheckCircle size={20} />
            : <AlertCircle size={20} />}
          {message}
        </div>
      )}

      {/* Shopify Configuration */}
      <div className="bg-white p-6 rounded-lg border border-gray-200 mb-6">
        <h2 className="text-2xl font-semibold mb-4 flex items-center gap-2">
          <span className="text-green-600">◆</span> Shopify Configuration
        </h2>
        <div className="space-y-4">
          <div>
            <label className="block text-sm font-medium text-gray-700 mb-2">Shopify Store URL</label>
            <input
              type="text"
              placeholder="mystore.myshopify.com"
              value={shopifyStore}
              onChange={(e) => setShopifyStore(e.target.value)}
              className="w-full px-4 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-green-500 focus:border-transparent"
            />
            <p className="text-xs text-gray-500 mt-1">Your Shopify store domain (without https://)</p>
          </div>
          <div>
            <label className="block text-sm font-medium text-gray-700 mb-2">Access Token</label>
            <div className="relative">
              <input
                type={showTokens ? 'text' : 'password'}
                placeholder="shpat_..."
                value={shopifyAccessToken}
                onChange={(e) => setShopifyAccessToken(e.target.value)}
                className="w-full px-4 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-green-500 focus:border-transparent pr-10"
              />
              <button
                onClick={() => setShowTokens(!showTokens)}
                className="absolute right-3 top-1/2 -translate-y-1/2 text-gray-500 hover:text-gray-700"
              >
                {showTokens ? <EyeOff size={18} /> : <Eye size={18} />}
              </button>
            </div>
            <p className="text-xs text-gray-500 mt-1">
              Get from Shopify Admin → Apps → App and sales channel settings → Admin API access
            </p>
          </div>
        </div>
      </div>

      <CourierStockSettings />
      {/* Shiprocket Configuration */}
      <div className="bg-white p-6 rounded-lg border border-gray-200 mb-6">
        <h2 className="text-2xl font-semibold mb-4 flex items-center gap-2">
          <span className="text-blue-600">◆</span> Shiprocket Configuration
        </h2>
        <div className="space-y-4">
          <div>
            <label className="block text-sm font-medium text-gray-700 mb-2">API Key</label>
            <div className="relative">
              <input
                type={showTokens ? 'text' : 'password'}
                placeholder="Your Shiprocket API Key"
                value={shiprocketApiKey}
                onChange={(e) => setShiprocketApiKey(e.target.value)}
                className="w-full px-4 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-transparent pr-10"
              />
              <button
                onClick={() => setShowTokens(!showTokens)}
                className="absolute right-3 top-1/2 -translate-y-1/2 text-gray-500 hover:text-gray-700"
              >
                {showTokens ? <EyeOff size={18} /> : <Eye size={18} />}
              </button>
            </div>
          </div>
          <div>
            <label className="block text-sm font-medium text-gray-700 mb-2">API Secret</label>
            <div className="relative">
              <input
                type={showTokens ? 'text' : 'password'}
                placeholder="Your Shiprocket API Secret"
                value={shiprocketApiSecret}
                onChange={(e) => setShiprocketApiSecret(e.target.value)}
                className="w-full px-4 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-transparent pr-10"
              />
              <button
                onClick={() => setShowTokens(!showTokens)}
                className="absolute right-3 top-1/2 -translate-y-1/2 text-gray-500 hover:text-gray-700"
              >
                {showTokens ? <EyeOff size={18} /> : <Eye size={18} />}
              </button>
            </div>
            <p className="text-xs text-gray-500 mt-1">
              Get from Shiprocket dashboard → Settings → Integrations
            </p>
          </div>
        </div>
      </div>

      {/* Save Button */}
      <div className="flex gap-4 mb-8">
        <button
          onClick={handleSave}
          disabled={loading}
          className="flex items-center gap-2 px-6 py-3 bg-blue-600 text-white rounded-lg hover:bg-blue-700 disabled:bg-gray-400 font-medium"
        >
          {loading ? <Loader size={20} className="animate-spin" /> : <Save size={20} />}
          {loading ? 'Saving...' : 'Save Configuration'}
        </button>
      </div>

      {/* Info: Manual Sync Note */}
      <div className="mb-6 bg-yellow-50 border border-yellow-200 p-4 rounded-lg">
        <p className="text-sm text-yellow-900">
          <strong>Note:</strong> CSV import is available below. API sync is configured via the <strong>Sync Shopify Orders</strong> button (requires <code>SHOPIFY_*</code> env vars on the server).
        </p>
      </div>

      {/* API Sync */}
      <div className="bg-white p-6 rounded-lg border border-gray-200 mb-6">
        <h2 className="text-2xl font-semibold mb-4">API Sync</h2>
        <div className="border-2 border-dashed border-green-300 rounded-lg p-6">
          <h3 className="font-semibold mb-3 flex items-center gap-2">
            <span className="text-green-600">◆</span> Sync Shopify Orders (last 72h)
          </h3>
          <p className="text-sm text-gray-600 mb-4">
            Pulls orders updated in the last 72 hours from Shopify via the GraphQL Admin API.
            De-dupes on <code>shopifyOrderId</code>; internal cost/status fields are preserved on updates.
            Also runs automatically once a day (Vercel cron).
          </p>
          <button
            type="button"
            disabled={loading}
            onClick={async () => {
              setLoading(true)
              setMessage('')
              try {
                const res = await fetch('/api/shopify/sync-trigger?pages=5&limit=100', {
                  method: 'POST',
                })
                const data = await res.json() as { ok: boolean; message?: string; fetched?: number; inserted?: number; updated?: number; skipped?: number }
                if (!data.ok) {
                  setMessage(`❌ ${data.message || 'Sync failed'}`)
                } else {
                  setMessage(`✅ Shopify sync: fetched ${data.fetched || 0}, inserted ${data.inserted || 0}, updated ${data.updated || 0}, skipped ${data.skipped || 0}`)
                  addSyncLog({
                    type: 'shopify_api_sync',
                    status: 'success',
                    shopifyOrdersSync: data.fetched,
                    shopifyOrdersImported: (data.inserted || 0) + (data.updated || 0),
                  })
                  onImportSuccess()
                }
              } catch (err) {
                setMessage(`❌ ${err instanceof Error ? err.message : 'Sync failed'}`)
              } finally {
                setLoading(false)
              }
            }}
            className="flex items-center gap-2 px-6 py-3 bg-green-600 text-white rounded-lg hover:bg-green-700 disabled:bg-gray-400 font-medium"
          >
            {loading ? <Loader size={18} className="animate-spin" /> : <span>⟳</span>}
            {loading ? 'Syncing...' : 'Sync Shopify Orders Now'}
          </button>
        </div>

        {/* Realtime Webhooks */}
        <div className="border-2 border-dashed border-blue-300 rounded-lg p-6 mt-4">
          <h3 className="font-semibold mb-3 flex items-center gap-2">
            <span className="text-blue-600">⚡</span> Real-time Sync (Shopify Webhooks)
          </h3>
          <p className="text-sm text-gray-600 mb-4">
            Register webhooks so new orders and fulfillment updates appear instantly —
            no waiting for the daily cron. Topics: <code>orders/create</code>,{' '}
            <code>orders/updated</code>, <code>orders/fulfilled</code>,{' '}
            <code>orders/cancelled</code>, <code>orders/paid</code>.
          </p>
          <button
            type="button"
            disabled={loading}
            onClick={async () => {
              setLoading(true)
              setMessage('')
              try {
                const res = await fetch('/api/shopify/register-webhooks', { method: 'POST' })
                const data = await res.json() as { ok: boolean; message?: string; created?: string[]; removed?: string[]; errors?: Array<{ topic: string; message: string }> }
                if (!data.ok) {
                  const errSummary = data.errors?.map(e => `${e.topic}: ${e.message}`).join('; ') || data.message
                  setMessage(`❌ Webhook registration: ${errSummary}`)
                } else {
                  setMessage(`✅ Webhooks registered: ${data.created?.join(', ') || 'none'}${data.removed?.length ? ` (replaced ${data.removed.length} old)` : ''}`)
                }
              } catch (err) {
                setMessage(`❌ ${err instanceof Error ? err.message : 'Registration failed'}`)
              } finally {
                setLoading(false)
              }
            }}
            className="flex items-center gap-2 px-6 py-3 bg-blue-600 text-white rounded-lg hover:bg-blue-700 disabled:bg-gray-400 font-medium"
          >
            {loading ? <Loader size={18} className="animate-spin" /> : <span>⚡</span>}
            {loading ? 'Registering...' : 'Enable Real-time Sync'}
          </button>
        </div>

        {/* Amazon API Sync */}
        <div className="border-2 border-dashed border-orange-300 rounded-lg p-6 mt-4">
          <h3 className="font-semibold mb-3 flex items-center gap-2">
            <span className="text-orange-600">◆</span> Sync Amazon Orders (last 72h)
          </h3>
          <p className="text-sm text-gray-600 mb-4">
            Pulls orders updated in the last 72 hours from Amazon.in via SP-API.
            De-dupes on <code>amazonOrderId</code>; internal cost/status fields are preserved on updates.
            Also runs automatically once a day (Vercel cron). Requires <code>AMAZON_*</code> env vars on the server.
          </p>
          <button
            type="button"
            disabled={loading}
            onClick={async () => {
              setLoading(true)
              setMessage('')
              try {
                const res = await fetch('/api/amazon/sync-trigger?pages=5', { method: 'POST' })
                const data = await res.json() as { ok: boolean; message?: string; fetched?: number; inserted?: number; updated?: number; skipped?: number }
                if (!data.ok) {
                  setMessage(`❌ ${data.message || 'Amazon sync failed'}`)
                } else {
                  setMessage(`✅ Amazon sync: fetched ${data.fetched || 0}, inserted ${data.inserted || 0}, updated ${data.updated || 0}, skipped ${data.skipped || 0}`)
                  addSyncLog({
                    type: 'amazon_api_sync',
                    status: 'success',
                    shopifyOrdersSync: data.fetched,
                    shopifyOrdersImported: (data.inserted || 0) + (data.updated || 0),
                  })
                  onImportSuccess()
                }
              } catch (err) {
                setMessage(`❌ ${err instanceof Error ? err.message : 'Amazon sync failed'}`)
              } finally {
                setLoading(false)
              }
            }}
            className="flex items-center gap-2 px-6 py-3 bg-orange-600 text-white rounded-lg hover:bg-orange-700 disabled:bg-gray-400 font-medium"
          >
            {loading ? <Loader size={18} className="animate-spin" /> : <span>⟳</span>}
            {loading ? 'Syncing...' : 'Sync Amazon Orders Now'}
          </button>
        </div>
      </div>

      {/* CSV Import */}
      <div className="bg-white p-6 rounded-lg border border-gray-200 mb-6">
        <h2 className="text-2xl font-semibold mb-4">CSV Import</h2>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
          {/* Shopify CSV Import */}
          <div className="border-2 border-dashed border-green-300 rounded-lg p-6">
            <h3 className="font-semibold mb-3 flex items-center gap-2">
              <span className="text-green-600">◆</span> Shopify CSV Import
            </h3>
            <p className="text-sm text-gray-600 mb-4">
              Upload a CSV file exported from Shopify with your orders. Supported columns: Order ID, Customer Name, Email, Phone, Product, Quantity, Price, Total, Date, etc.
            </p>
            <label className="flex items-center justify-center gap-2 px-4 py-3 bg-green-50 border-2 border-green-300 rounded-lg cursor-pointer hover:bg-green-100 transition">
              <Upload size={18} className="text-green-600" />
              <span className="text-sm font-medium text-green-700">Choose CSV File</span>
              <input
                type="file"
                accept=".csv"
                onChange={handleShopifyCSVImport}
                disabled={isImporting}
                className="hidden"
              />
            </label>
          </div>

          {/* Shiprocket CSV Import */}
          <div className="border-2 border-dashed border-blue-300 rounded-lg p-6">
            <h3 className="font-semibold mb-3 flex items-center gap-2">
              <span className="text-blue-600">◆</span> Shiprocket CSV Import
            </h3>
            <p className="text-sm text-gray-600 mb-4">
              Upload a CSV file exported from Shiprocket with shipment tracking data. Supported columns: Order ID, Tracking Number, Status, Shipped Date, Delivered Date, etc.
            </p>
            <label className="flex items-center justify-center gap-2 px-4 py-3 bg-blue-50 border-2 border-blue-300 rounded-lg cursor-pointer hover:bg-blue-100 transition">
              <Upload size={18} className="text-blue-600" />
              <span className="text-sm font-medium text-blue-700">Choose CSV File</span>
              <input
                type="file"
                accept=".csv"
                onChange={handleShiprocketCSVImport}
                disabled={isImporting}
                className="hidden"
              />
            </label>
          </div>
        </div>

        {isImporting && (
          <div className="mt-6 bg-blue-50 border border-blue-200 p-6 rounded-lg">
            <div className="flex items-center gap-3 mb-3">
              <Loader size={20} className="animate-spin text-blue-600" />
              <span className="font-semibold text-blue-900">{importStatus}</span>
            </div>
            <div className="w-full bg-gray-200 rounded-full h-4 overflow-hidden">
              <div
                className="bg-gradient-to-r from-blue-500 to-blue-600 h-4 rounded-full transition-all duration-300 ease-out flex items-center justify-end pr-2"
                style={{ width: `${importProgress}%` }}
              >
                {importProgress > 10 && (
                  <span className="text-[10px] font-bold text-white">{importProgress}%</span>
                )}
              </div>
            </div>
          </div>
        )}
      </div>

      {/* Sync Status */}
      <div className="bg-white p-6 rounded-lg border border-gray-200">
        <h2 className="text-2xl font-semibold mb-4">Sync Status &amp; Logs</h2>

        {lastSyncTime && (
          <div className="bg-blue-50 border border-blue-200 p-4 rounded-lg mb-4">
            <p className="text-sm text-blue-900">
              Last sync: <strong>{new Date(lastSyncTime).toLocaleString()}</strong>
            </p>
          </div>
        )}

        <div className="space-y-3">
          {syncLogs.length === 0 ? (
            <p className="text-gray-500 text-center py-8">No sync logs yet. Import a CSV to get started.</p>
          ) : (
            syncLogs.map((log) => (
              <div
                key={log.id}
                className={`p-4 rounded-lg border-l-4 ${
                  log.status === 'success'
                    ? 'bg-green-50 border-green-500 text-green-900'
                    : 'bg-red-50 border-red-500 text-red-900'
                }`}
              >
                <div className="flex justify-between items-start">
                  <div>
                    <p className="font-semibold capitalize">{log.type?.replace(/_/g, ' ')}</p>
                    <p className="text-sm opacity-75">
                      {log.shopifyOrdersImported != null && `Shopify: ${log.shopifyOrdersImported} orders`}
                      {log.shopifyOrdersImported != null && log.shiprocketShipmentsImported != null && ' | '}
                      {log.shiprocketShipmentsImported != null && `Shiprocket: ${log.shiprocketShipmentsImported} shipments`}
                    </p>
                    {log.error && <p className="text-sm mt-1">Error: {log.error}</p>}
                  </div>
                  <span className="text-xs opacity-75">
                    {new Date(log.timestamp).toLocaleTimeString()}
                  </span>
                </div>
              </div>
            ))
          )}
        </div>
      </div>

      {/* Info Box */}
      <div className="mt-8 bg-blue-50 border border-blue-200 p-6 rounded-lg">
        <h3 className="font-semibold mb-3 text-blue-900">How it works</h3>
        <ul className="text-sm text-blue-900 space-y-2 list-disc list-inside">
          <li><strong>CSV Import:</strong> Upload Shopify or Shiprocket CSV files to bulk import historical data</li>
          <li><strong>Shopify Import:</strong> Orders are saved directly to your Supabase database</li>
          <li><strong>Shiprocket Import:</strong> Matches shipments to existing orders or creates new entries</li>
          <li><strong>Sync Logs:</strong> View history of all imports below</li>
        </ul>
      </div>

      {/* Product Catalog Mapping */}
      <div className="mt-8 bg-white border border-gray-200 rounded-lg p-6">
        <div className="flex items-center justify-between mb-4 flex-wrap gap-3">
          <div>
            <h3 className="font-semibold text-gray-900 text-lg">Product Mapping (SKU → Inventory Outfit)</h3>
            <p className="text-sm text-gray-600 mt-1">
              Link external product titles / SKUs from Amazon, Shopify etc. to your inventory outfits.
              Once mapped, past + future orders auto-match and stock deducts correctly.
            </p>
          </div>
          <button
            type="button"
            onClick={loadCatalog}
            disabled={catalogLoading}
            className="px-4 py-2 bg-gray-900 text-white rounded hover:bg-gray-800 disabled:opacity-50 text-sm"
          >
            {catalogLoading ? 'Loading…' : catalogEntries.length ? 'Reload' : 'Load Catalog'}
          </button>
        </div>

        {catalogMsg && (
          <div className="mb-3 p-3 bg-blue-50 border border-blue-200 text-blue-900 text-sm rounded">
            {catalogMsg}
          </div>
        )}

        {catalogEntries.length > 0 && (
          <>
            <div className="flex gap-2 mb-3 flex-wrap items-center">
              <span className="text-xs text-gray-500">Filter:</span>
              {(['unmapped', 'mapped', 'all'] as const).map((f) => (
                <button
                  key={f}
                  type="button"
                  onClick={() => setCatalogFilter(f)}
                  className={`px-3 py-1 text-xs rounded border ${
                    catalogFilter === f
                      ? 'bg-gray-900 text-white border-gray-900'
                      : 'bg-white text-gray-700 border-gray-300'
                  }`}
                >
                  {f}
                </button>
              ))}
              <span className="text-xs text-gray-500 ml-3">Platform:</span>
              <select
                value={platformFilter}
                onChange={(e) => setPlatformFilter(e.target.value)}
                className="px-2 py-1 text-xs border border-gray-300 rounded"
              >
                <option value="all">all</option>
                {Array.from(new Set(catalogEntries.map((e) => e.platform))).map((p) => (
                  <option key={p} value={p}>
                    {p}
                  </option>
                ))}
              </select>
              <span className="text-xs text-gray-500 ml-3">
                {catalogEntries.filter((e) => !e.mappedOutfitId).length} unmapped /{' '}
                {catalogEntries.length} total
              </span>
            </div>

            <div className="overflow-x-auto border border-gray-200 rounded">
              <table className="min-w-full text-sm">
                <thead className="bg-gray-50 text-gray-700">
                  <tr>
                    <th className="px-3 py-2 text-left font-medium">Platform</th>
                    <th className="px-3 py-2 text-left font-medium">SKU</th>
                    <th className="px-3 py-2 text-left font-medium">Title</th>
                    <th className="px-3 py-2 text-right font-medium">Orders</th>
                    <th className="px-3 py-2 text-left font-medium">Mapped Outfit</th>
                    <th className="px-3 py-2 text-left font-medium">Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {catalogEntries
                    .filter((e) => {
                      if (catalogFilter === 'unmapped' && e.mappedOutfitId) return false
                      if (catalogFilter === 'mapped' && !e.mappedOutfitId) return false
                      if (platformFilter !== 'all' && e.platform !== platformFilter) return false
                      return true
                    })
                    .map((e) => {
                      const key = `${e.platform}::${e.sku || `T:${e.title}`}`
                      const selected = pendingOutfit[key] || e.mappedOutfitId || ''
                      const isMapped = !!e.mappedOutfitId
                      return (
                        <tr key={key} className={`border-t border-gray-100 ${isMapped ? 'bg-green-50' : ''}`}>
                          <td className="px-3 py-2 whitespace-nowrap">
                            {isMapped && (
                              <span className="mr-1 text-green-600" title="Mapped">✓</span>
                            )}
                            <span className="inline-block px-2 py-0.5 rounded text-xs bg-gray-100">
                              {e.platform}
                            </span>
                          </td>
                          <td className="px-3 py-2 font-mono text-xs text-gray-700 max-w-[140px] truncate" title={e.sku}>
                            {e.sku || <span className="text-gray-400 italic">—</span>}
                          </td>
                          <td
                            className="px-3 py-2 text-gray-800 max-w-[360px] truncate"
                            title={e.title}
                          >
                            {e.title || <span className="text-gray-400 italic">(no title)</span>}
                          </td>
                          <td className="px-3 py-2 text-right text-gray-700">{e.orderCount}</td>
                          <td className="px-3 py-2">
                            <select
                              value={selected}
                              onChange={(ev) =>
                                setPendingOutfit((p) => ({ ...p, [key]: ev.target.value }))
                              }
                              className="min-w-[220px] max-w-[320px] px-2 py-1 border border-gray-300 rounded text-sm"
                            >
                              <option value="">— Select outfit —</option>
                              {outfitOptions.map((o) => (
                                <option key={o.id} value={o.id}>
                                  {o.name || '(unnamed)'}
                                  {o.sku ? ` [${o.sku}]` : ''}
                                </option>
                              ))}
                            </select>
                          </td>
                          <td className="px-3 py-2 whitespace-nowrap">
                            <button
                              type="button"
                              onClick={() => saveAlias(e, false)}
                              disabled={savingKey === key || !(pendingOutfit[key] || e.mappedOutfitId)}
                              className="px-2 py-1 text-xs bg-blue-600 text-white rounded hover:bg-blue-700 disabled:opacity-50 mr-1"
                              title="Save mapping and backfill order outfit links"
                            >
                              {savingKey === key ? '…' : 'Save'}
                            </button>
                            <button
                              type="button"
                              onClick={() => saveAlias(e, true)}
                              disabled={savingKey === key || !(pendingOutfit[key] || e.mappedOutfitId)}
                              className="px-2 py-1 text-xs bg-green-600 text-white rounded hover:bg-green-700 disabled:opacity-50"
                              title="Save + deduct stock on matched orders"
                            >
                              Save + Deduct
                            </button>
                            {lastSavedKey === key && (
                              <span className="ml-2 text-green-700 text-xs font-medium">✓ Saved</span>
                            )}
                          </td>
                        </tr>
                      )
                    })}
                </tbody>
              </table>
            </div>
          </>
        )}

        {!catalogLoading && catalogEntries.length === 0 && (
          <p className="text-sm text-gray-500 italic">
            Click &ldquo;Load Catalog&rdquo; to pull all distinct products from your orders.
          </p>
        )}
      </div>

      <div className="mt-6 bg-purple-50 border border-purple-200 p-6 rounded-lg">
        <h3 className="font-semibold mb-3 text-purple-900">Real-time Sync</h3>
        <p className="text-sm text-purple-900 mb-3">
          Configure Shopify order webhooks and Shiprocket pickup-based stock above. Shiprocket tracking requires its server webhook token and an explicit stock-policy enable step. CSV import remains available; importing a CSV does not establish a verified courier pickup.
        </p>
      </div>
    </div>
  )
}
