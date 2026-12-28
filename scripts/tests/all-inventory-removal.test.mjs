import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'

test('only the All Inventory dashboard is removed; stock, scanning and billing stay wired', () => {
  const page = readFileSync('src/app/page.tsx', 'utf8')
  assert.doesNotMatch(page, /all_inventory|All Inventory|UniversalInventoryDashboard/)
  assert.equal(existsSync('src/components/UniversalInventoryDashboard.tsx'), false)
  assert.match(page, /id: 'inventory', label: 'Inventory'/)
  assert.match(page, /id: 'stock_history', label: 'Stock History'/)
  for (const component of ['Inventory', 'StockHistory', 'Orders', 'OfflineStoreLazy', 'BarcodeScanListener', 'InventoryUnitScanModal']) {
    assert.match(page, new RegExp(`<${component}\\b`))
  }
  for (const path of [
    'src/app/scan/page.tsx', 'src/components/fc/FCFabrics.tsx',
    'src/app/api/inventory/operations/route.ts', 'src/app/api/inventory/units/route.ts',
    'src/app/api/barcode/lookup/route.ts', 'src/app/api/barcode/stock/route.ts',
    'src/app/api/fc/checkout/route.ts',
  ]) assert.equal(existsSync(path), true, `${path} must remain available`)
})

test('Performance dashboard is removed while other reporting screens remain wired', () => {
  const page = readFileSync('src/app/page.tsx', 'utf8')
  assert.equal(existsSync('src/components/PerformanceDashboard.tsx'), false)
  assert.doesNotMatch(page, /PerformanceDashboard|id: 'performance'|activeTab === 'performance'/)
  for (const component of ['Dashboard', 'SalesTrends', 'FinancialInsights', 'Finance']) {
    assert.match(page, new RegExp(`<${component}\\b`))
  }
  for (const id of ['home', 'trends', 'financial', 'finance']) {
    assert.match(page, new RegExp(`id: '${id}'`))
  }
})
