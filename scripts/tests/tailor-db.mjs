import { execFileSync } from 'node:child_process'

export function sql(statement) {
  return execFileSync('psql', [process.env.TEST_DATABASE_URL, '-X', '-A', '-t', '-q', '-v', 'ON_ERROR_STOP=1'], { input: statement, encoding: 'utf8' }).trim()
}

export function reset() {
  const optional = sql(`select coalesce(string_agg(name||', ',''),'') from unnest(array['offline_stock_group_history','offline_stock_groups','fabric_selling_defaults','fabric_selling_requests','offline_checkout_drafts','offline_checkout_draft_requests','offline_job_costs','offline_receipt_modes','inventory_price_guidance_audit','inventory_price_guidance']) name where to_regclass('public.'||name) is not null;`)
  sql(`truncate ${optional} offline_tailoring_actions, offline_customer_audit, offline_order_changes, inventory_operations, inventory_barcode_replacements, fba_inventory, stock_requests, franchise_stock, franchise_orders, franchise_bill_counters, offline_orders, offline_customers, offline_store_bill_counters, fc_fabrics, tailor_floor_documents, tailor_stock_events, tailor_order_reservations, tailor_order_links, tailor_production_batches, inventory_events, inventory_rack_periods, interstore_invoice_lines, inventory_units, purchase_invoice_payments, purchase_invoices, fabrics, production_orders, production_batches, production_line;
    insert into fabrics(id,name,type,"currentLength","costPerMeter") values('fabric','Test fabric','fabric',100,100);
    insert into fabrics(id,name,type,"parentFabricId","lengthRequiredPerOutfit","stockBreakdown") values('outfit','Test outfit','outfit','fabric',2.5,'{"M":5,"L":0}');`)
}

export function write(id, data, patch = false, collection = 'ledger') {
  const legacyStart = collection === 'priority_tasks' && data.status === 'in_progress'
    ? `begin; select set_config('poshakh.live_start','${id}',true);`
    : ''
  const finishLegacyStart = legacyStart ? ' commit;' : ''
  return JSON.parse(sql(`${legacyStart} select tailor_write_document('${collection}','${id}','${JSON.stringify(data).replaceAll("'", "''")}'::jsonb,${patch},'Test admin');${finishLegacyStart}`).split('\n').find(line => line.startsWith('{')))
}

export function production(extra = {}) {
  return { type: 'production', product: 'Test outfit', platform: 'Shopify / Website', orderNumber: '', workType: 'Both', sizes: { M: 2 }, totalPieces: 2, pieceRate: 250, qcStatus: 'pending', ...extra }
}

export function value(expression) {
  return Number(sql(`select ${expression};`))
}