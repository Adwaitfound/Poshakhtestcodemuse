import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import ts from 'typescript'

const source = readFileSync('src/lib/stock-sales-insights.ts', 'utf8')
const code = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }).outputText
const module = { exports: {} }
new Function('module', 'exports', code)(module, module.exports)
const { stockSalesInsights } = module.exports
const now = new Date('2026-11-25T12:00:00Z')
const units = [
  { id: 'a', barcode: 'A', item_name: 'Shirt', product_id: 'p', unit_type: 'outfit', current_quantity: 1, status: 'on_rack', location_type: 'fc', purchase_invoice_id: 'i', created_at: '2026-08-01T00:00:00Z' },
  { id: 'b', barcode: 'B', item_name: 'Fabric', product_id: 'f', unit_type: 'fabric_roll', current_quantity: 7, status: 'available', location_type: 'br', purchase_invoice_id: null, created_at: '2026-10-01T00:00:00Z' },
  { id: 'c', barcode: 'C', item_name: 'Sold shirt', product_id: 'p', unit_type: 'outfit', current_quantity: 0, status: 'sold', location_type: 'fc', purchase_invoice_id: 'i', created_at: '2026-09-01T00:00:00Z' },
]
const event = (id, order, type, quantity, at = '2026-11-01T00:00:00Z') => ({ inventory_unit_id: id, reference_id: order, event_type: type, quantity_delta: quantity, occurred_at: at })
const input = () => ({
  units, now, categories: { p: 'Shirt', f: 'Fabric' }, orderStatuses: { valid: 'Taken', cancelled: 'Cancelled' },
  events: [event('c', 'valid', 'sold', -1), event('b', 'valid', 'quantity_adjustment', -3), event('b', 'valid', 'return_received', 1),
    event('c', 'cancelled', 'sold', -1), event('c', 'missing', 'sold', -1), event('c', 'valid', 'sold', -1, '2026-06-01T00:00:00Z')],
  invoiceRows: [{ id: 'i', code: 'I-1', vendor_id: 'v', total: 1000, due_date: '2026-12-01', payment_type: 'credit', status: 'live' },
    { id: 'advance', code: 'I-2', vendor_id: 'v', total: 500, due_date: '2026-11-01', payment_type: 'advance', status: 'live' }],
  payments: [{ invoice_id: 'i', amount: 250 }],
  vendors: [{ id: 'v', name: 'Supplier', is_internal: false }],
  rack: [{ inventory_unit_id: 'a', location_type: 'fc', started_at: '2026-11-20T12:00:00Z' }],
})

test('tracked sales, corrections, supplier balances and rack ages stay separate and explicit', () => {
  const result = stockSalesInsights(input())
  assert.equal(result.types.find(row => row.type === 'Shirt').pieces, 1)
  assert.equal(result.types.find(row => row.type === 'Fabric').metres, 2)
  assert.equal(result.types.find(row => row.type === 'Fabric').stockMetres, 7)
  assert.deepEqual(result.vendors[0], { id: 'v', name: 'Supplier', pieces: 1, metres: 0, outstanding: 750, dueDate: '2026-12-01', invoices: 1 })
  assert.equal(result.aged.find(row => row.id === 'a').rackDays, 5)
  assert.equal(result.aged.find(row => row.id === 'b').rackDays, null)
  assert.deepEqual(result.combinations, [{ type: 'Shirt', vendor: 'Supplier', vendorId: 'v', pieces: 1, metres: 0 }])
  assert.deepEqual(result.coverage, { stockLabels: 2, unlinkedStockLabels: 1, unknownTypeLabels: 0, openRackLabels: 1, missingOrderEvents: 1,
    trackedSalesMovements: 3, unlinkedSalesMovements: 2, unknownTypeSalesMovements: 0 })
})

test('unlinked and mismatched records are not assigned invented vendors or rack ages', () => {
  const data = input()
  data.rack[0].location_type = 'br'
  data.categories = {}
  data.vendors = [{ id: 'v', name: 'Internal', is_internal: true }]
  const result = stockSalesInsights(data)
  assert.equal(result.aged.find(row => row.id === 'a').rackDays, null)
  assert.equal(result.aged.find(row => row.id === 'a').vendor, null)
  assert.equal(result.vendors.length, 0)
  assert.equal(result.combinations.length, 0)
  assert.equal(result.coverage.unknownTypeLabels, 2)
})
