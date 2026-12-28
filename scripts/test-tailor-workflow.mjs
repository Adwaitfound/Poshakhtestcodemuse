import { execFileSync, spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'

const onlineStockOnly = process.argv.includes('--online-stock-only')
const orderMediaOnly = process.argv.includes('--order-media-only')
const bankStatementTests = onlineStockOnly || orderMediaOnly ? { status: 0 } : spawnSync(process.execPath, ['--test',
  'scripts/tests/bank-statement.test.mjs',
  'scripts/tests/bank-statement-api.test.mjs',
  'scripts/tests/bank-statement-ui.test.mjs',
  'scripts/tests/meta-finance.test.mjs',
  'scripts/tests/tailor-order-shortages.test.mjs',
  'scripts/tests/tailor-order-shortages-ui.test.mjs',
  'scripts/tests/team-login.test.mjs',
  'scripts/tests/scanner-camera.test.mjs',
  'scripts/tests/qc-photo-capture.test.mjs',
], { stdio: 'inherit', env: process.env })
if (bankStatementTests.status !== 0) process.exit(bankStatementTests.status || 1)
if (process.argv.includes('--bank-statements-only')) process.exit(0)

const directory = mkdtempSync(join(process.cwd(), '.poshakh-tailor-test-'))
const port = 55440
const firebaseSyncTests = onlineStockOnly || orderMediaOnly ? { status: 0 } : spawnSync(process.execPath, ['--test', 'scripts/tests/tailor-firebase-sync.test.mjs'], { stdio: 'inherit', env: process.env })
if (firebaseSyncTests.status !== 0) {
  rmSync(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  process.exit(firebaseSyncTests.status || 1)
}
const addressesOnly = process.argv.includes('--customer-addresses-only')
const sizeStockOnly = process.argv.includes('--size-stock-only')
const scanDiscountOnly = process.argv.includes('--scan-discounts-only')
const categoriesOnly = sizeStockOnly || process.argv.includes('--product-categories-only')
const datesOnly = addressesOnly || process.argv.includes('--business-dates-only')
const editOnly = process.argv.includes('--unified-edit-only')
const locationsOnly = process.argv.includes('--location-stock-only')
const sellingLengthsOnly = process.argv.includes('--fabric-selling-only')
const customerMergeOnly = process.argv.includes('--customer-merge-only')
const materialDraftsOnly = customerMergeOnly || sellingLengthsOnly || process.argv.includes('--material-drafts-only')
const customerAppOnly = process.argv.includes('--customer-app-only')
const customerTailoringOnly = orderMediaOnly || customerAppOnly || materialDraftsOnly || process.argv.includes('--customer-tailoring-only')
const profitOnly = process.argv.includes('--profit-only')
const financeOnly = profitOnly || process.argv.includes('--payment-finance-only')
const unifiedOnly = scanDiscountOnly || financeOnly || locationsOnly || categoriesOnly || datesOnly || editOnly || customerTailoringOnly || process.argv.includes('--unified-only')
const checkoutOnly = onlineStockOnly || unifiedOnly || process.argv.includes('--checkout-only')
let started = false
try {
  execFileSync('initdb', ['-D', directory, '-A', 'trust', '-U', 'postgres', '-E', 'UTF8'], { stdio: ['ignore', 'ignore', 'inherit'] })
  execFileSync('pg_ctl', ['-D', directory, '-l', join(directory, 'server.log'), '-o', `-p ${port} -h 127.0.0.1 -k "${process.cwd()}"`, '-w', 'start'], { stdio: 'inherit' })
  started = true
  const url = `postgresql://postgres@127.0.0.1:${port}/postgres`
  const args = [url, '-X', '-v', 'ON_ERROR_STOP=1']
  execFileSync('psql', args, { input: `create role anon; create role authenticated; create role service_role;
    create table vendors(id text primary key,name text,phone text);
    create table bank_transactions(id uuid primary key default gen_random_uuid(),txn_date date,particulars text,reference text,debit numeric,credit numeric,balance numeric,account text,category text,subcategory text,is_revenue boolean default false,is_owner_capital boolean default false,notes text,source text,created_at timestamptz default now(),updated_at timestamptz);
    create table fabrics(id text primary key,name text,type text,sku text,unit text,"vendorName" text,"imageUrl" text,"parentFabricId" text,"lengthRequiredPerOutfit" numeric,"currentLength" numeric,"stockBreakdown" jsonb,"costPerMeter" numeric,"actualCostPerMeter" numeric,"stitchingCost" numeric,"productionCostPerPiece" numeric,"sellingPrice" numeric,"updatedAt" timestamptz);
    create table offline_orders(id text primary key,data jsonb not null,created_at timestamptz not null default now());
    create table offline_customers(id text primary key,data jsonb not null,created_at timestamptz not null default now());
    create table fc_fabrics(id uuid primary key,data jsonb not null,created_at timestamptz not null default now());
    create table fba_inventory(id uuid primary key default gen_random_uuid(),data jsonb not null,created_at timestamptz not null default now());
    create table franchise_stock(id uuid primary key default gen_random_uuid(),franchise_id text,franchise_name text,warehouse_item_id text,warehouse_source text,item_name text,item_type text,quantity numeric not null default 0,meters numeric not null default 0,selling_price numeric,cost_price numeric,sold_count integer not null default 0,created_at timestamptz not null default now(),updated_at timestamptz);
    create table stock_requests(id uuid primary key default gen_random_uuid(),franchise_id text,franchise_name text,item_id uuid,item_name text,requested_qty integer,status text,auto_triggered boolean,remaining_qty numeric,created_at timestamptz,created_by text);
    create table franchise_orders(id uuid primary key default gen_random_uuid(),franchise_id text,franchise_name text,order_number text,customer_name text,customer_phone text,customer_id text,items jsonb,total_amount numeric,paid_amount numeric,balance_amount numeric,payment_mode text,status text,order_type text,notes text,created_by text,created_at timestamptz,data jsonb);
    create table production_orders(id text primary key,"orderNumber" text,platform text,source text,status text,"fulfillmentStatus" text,"outfitName" text,"outfitId" text,quantity integer,"productionCostPerPiece" numeric,"fabricCost" numeric,"stitchingCost" numeric,"stockDeductedAt" timestamptz,"createdAt" timestamptz,"updatedAt" timestamptz,notes text,data jsonb,items jsonb);
    create table production_batches(id text primary key,"outfitId" text,"outfitName" text,"outfitImageUrl" text,"fabricId" text,"fabricName" text,"fabricUsed" numeric,"fabricCostPerMeter" numeric,"fabricPerPiece" numeric,"actualFabricPerPiece" numeric,variance numeric,"sizeBreakdown" jsonb,"totalPieces" integer,"receivedBreakdown" jsonb,"totalReceivedPieces" integer,"fabricCostPerPiece" numeric,"stitchingCostPerPiece" numeric,"stitchingCostTotal" numeric,"totalCostPerPiece" numeric,"tailorName" text,status text,"createdAt" timestamptz,created_at timestamptz,"updatedAt" timestamptz,notes text,data jsonb,"receivedDate" timestamptz);
    create table production_line(id text primary key,name text,type text,"outfitId" text,"outfitName" text,"imageUrl" text,"fromBatch" boolean,"batchId" text,"fabricId" text,"fabricName" text,"fabricLength" text,"fabricCost" text,"fabricCostPerMeter" text,"tailorName" text,"tailorCost" text,"totalCost" numeric,"totalPieces" integer,"sizeBreakdown" jsonb,"currentStage" text,"createdAt" timestamptz,created_at timestamptz,"updatedAt" timestamptz,notes text,"readyToSellAt" timestamptz);`, stdio: ['pipe', 'ignore', 'inherit'] })
  for (const migration of ['20260911000000_create_inventory_identity_ledger.sql', '20261002010000_fc_shared_online_sale.sql', '20261012000000_master_offline_branch_inventory.sql', '20261004000000_create_tailor_floor_documents.sql', '20261006000000_tailor_floor_photo_lightweight_view.sql', '20261006010000_tailor_inventory_workflow.sql', '20261006020000_tailor_live_handover_timing.sql', '20261006030000_tailor_floor_cached_list_data.sql', '20261006040000_tailor_stock_commitments.sql', '20261006050000_tailor_myntra_task_dispatch.sql', '20261006060000_tailor_shopify_task_approval.sql', '20261006070000_tailor_active_task_read_index.sql', '20261006080000_tailor_shopify_product_correction.sql', '20261006090000_tailor_task_management.sql', '20261012010000_master_offline_readymade_billing.sql', '20261012020000_offline_order_cached_list_data.sql']) {
    execFileSync('psql', [...args, '--single-transaction', '-f', `supabase/migrations/${migration}`], { stdio: ['ignore', 'ignore', 'inherit'] })
  }
  execFileSync('psql', [...args, '--single-transaction', '-f', 'supabase/migrations/20261012030000_universal_barcode_registration.sql'], { stdio: ['ignore', 'ignore', 'inherit'] })
  execFileSync('psql', [...args, '--single-transaction', '-f', 'supabase/migrations/20261012040000_universal_inventory_operations.sql'], { stdio: ['ignore', 'ignore', 'inherit'] })
  execFileSync('psql', [...args, '--single-transaction', '-f', 'supabase/migrations/20261014020000_manual_inventory_adjustment.sql'], { stdio: ['ignore', 'ignore', 'inherit'] })
  execFileSync('psql', [...args, '--single-transaction', '-f', 'supabase/migrations/20261015000000_admin_offline_order_editing.sql'], { stdio: ['ignore', 'ignore', 'inherit'] })
  execFileSync('psql', [...args, '--single-transaction', '-f', 'supabase/migrations/20261013000000_standardize_existing_barcodes.sql'], { stdio: ['ignore', 'ignore', 'inherit'] })
  execFileSync('psql', [...args, '--single-transaction', '-f', 'supabase/migrations/20261013020000_franchise_barcode_billing.sql'], { stdio: ['ignore', 'ignore', 'inherit'] })
  for (const migration of ['20261019000000_store_sale_physical_only.sql', '20261019010000_vendor_purchase_invoices.sql', '20261019020000_invoice_finance_link.sql', '20261020000000_combined_offline_bills.sql', '20261020010000_cancel_offline_bills.sql', '20261020020000_reconcile_duplicate_suit_rolls.sql', '20261021000000_tailor_live_start.sql', '20261023010000_interstore_transfer_payables.sql']) {
    execFileSync('psql', [...args, '--single-transaction', '-f', `supabase/migrations/${migration}`], { stdio: ['ignore', 'ignore', 'inherit'] })
  }
  execFileSync('psql', [...args, '--single-transaction', '-f', 'supabase/migrations/20261025000000_branch_fabric_metres.sql'], { stdio: ['ignore', 'ignore', 'inherit'] })
  execFileSync('psql', [...args, '--single-transaction', '-f', 'supabase/migrations/20261026000000_offline_sale_integrity.sql'], { stdio: ['ignore', 'ignore', 'inherit'] })
  execFileSync('psql', [...args, '-f', 'supabase/migrations/20261027000000_offline_discounts.sql'], { stdio: ['ignore', 'ignore', 'inherit'] })
  execFileSync('psql', [...args, '-f', 'supabase/migrations/20261027010000_saree_and_fabric_offers.sql'], { stdio: ['ignore', 'ignore', 'inherit'] })
  const result = checkoutOnly ? { status: 0 } : spawnSync(process.execPath, ['--test', '--test-concurrency=1', 'scripts/tests/tailor-production.test.mjs', 'scripts/tests/tailor-orders.test.mjs', 'scripts/tests/tailor-security.test.mjs', 'scripts/tests/offline-sales.test.mjs', 'scripts/tests/offline-bill.test.mjs', 'scripts/tests/offline-sale-api.test.mjs', 'scripts/tests/offline-discounts.test.mjs', 'scripts/tests/offline-discount-api.test.mjs'], { stdio: 'inherit', env: { ...process.env, TEST_DATABASE_URL: url } })
  process.exitCode = result.status ?? 1
  if (process.exitCode === 0) {
    // Verify the historical workflow first, then its intentional stock-policy replacement.
    execFileSync('psql', [...args, '-f', 'supabase/migrations/20261027020000_simple_online_stock.sql'], { stdio: ['ignore', 'ignore', 'inherit'] })
    execFileSync('psql', [...args, '-f', 'supabase/migrations/20261028000000_online_readymade_manual_stock.sql'], { stdio: ['ignore', 'ignore', 'inherit'] })
    execFileSync('psql', [...args, '-f', 'supabase/migrations/20261217000000_online_fabric_manual_stock.sql'], { stdio: ['ignore', 'ignore', 'inherit'] })
    execFileSync('psql', [...args, '-f', 'supabase/migrations/20261028010000_offline_colour_inventory.sql'], { stdio: ['ignore', 'ignore', 'inherit'] })
    execFileSync('psql', [...args, '-f', 'supabase/migrations/20261028020000_offline_product_variations.sql'], { stdio: ['ignore', 'ignore', 'inherit'] })
    execFileSync('psql', [...args, '-f', 'supabase/migrations/20261028030000_offline_group_id_compatibility.sql'], { stdio: ['ignore', 'ignore', 'inherit'] })
    execFileSync('psql', [...args, '-f', 'supabase/migrations/20261028040000_offline_variation_photos.sql'], { stdio: ['ignore', 'ignore', 'inherit'] })
    execFileSync('psql', [...args, '-f', 'supabase/migrations/20261102000000_shared_product_categories.sql'], { stdio: ['ignore', 'ignore', 'inherit'] })
    execFileSync('psql', [...args, '-f', 'supabase/migrations/20261203000000_variation_group_purchase_defaults.sql'], { stdio: ['ignore', 'ignore', 'inherit'] })
    execFileSync('psql', [...args, '-f', 'supabase/migrations/20261118010000_stock_editing_and_sizes.sql'], { stdio: ['ignore', 'ignore', 'inherit'] })
    execFileSync('psql', [...args, '-f', 'supabase/migrations/20261124000000_size_stock_adjustments.sql'], { stdio: ['ignore', 'ignore', 'inherit'] })
    execFileSync('psql', [...args, '-f', 'supabase/migrations/20261118020000_remove_product_types.sql'], { stdio: ['ignore', 'ignore', 'inherit'] })
    execFileSync('psql', [...args, '-f', 'supabase/migrations/20261029000000_unified_offline_checkout.sql'], { stdio: ['ignore', 'ignore', 'inherit'] })
    execFileSync('psql', [...args, '-f', 'supabase/migrations/20261029010000_customer_confirmed_measurements.sql'], { stdio: ['ignore', 'ignore', 'inherit'] })
    execFileSync('psql', [...args, '-f', 'supabase/migrations/20261030010000_master_offline_team.sql'], { stdio: ['ignore', 'ignore', 'inherit'] })
    execFileSync('psql', [...args, '-f', 'supabase/migrations/20261124010000_employee_manual_discounts.sql'], { stdio: ['ignore', 'ignore', 'inherit'] })
    execFileSync('psql', [...args, '-f', 'supabase/migrations/20261030020000_customer_fabric_jobs.sql'], { stdio: ['ignore', 'ignore', 'inherit'] })
    execFileSync('psql', [...args, '-f', 'supabase/migrations/20261030030000_team_staff_both_stores.sql'], { stdio: ['ignore', 'ignore', 'inherit'] })
    execFileSync('psql', [...args, '-f', 'supabase/migrations/20261030040000_stitching_stage_quality.sql'], { stdio: ['ignore', 'ignore', 'inherit'] })
    execFileSync('psql', [...args, '-f', 'supabase/migrations/20261101000000_offline_tailor_dispatch.sql'], { stdio: ['ignore', 'ignore', 'inherit'] })
    execFileSync('psql', [...args, '-f', 'supabase/migrations/20261101010000_unified_offline_order_editing.sql'], { stdio: ['ignore', 'ignore', 'inherit'] })
    execFileSync('psql', [...args, '-f', 'scripts/tests/offline-business-dates-seed.sql'], { stdio: ['ignore', 'ignore', 'inherit'] })
    execFileSync('psql', [...args, '-f', 'supabase/migrations/20261101020000_offline_order_business_dates.sql'], { stdio: ['ignore', 'ignore', 'inherit'] })
    execFileSync('psql', [...args, '-f', 'supabase/migrations/20261101030000_offline_customer_addresses.sql'], { stdio: ['ignore', 'ignore', 'inherit'] })
    execFileSync('psql', [...args, '-f', 'supabase/migrations/20261103000000_customer_tailoring_bills.sql'], { stdio: ['ignore', 'ignore', 'inherit'] })
    if (materialDraftsOnly) execFileSync('psql', [...args, '-f', 'supabase/migrations/20261127000000_confirm_shared_customer_phone.sql'], { stdio: ['ignore', 'ignore', 'inherit'] })
    execFileSync('psql', [...args, '-f', 'supabase/migrations/20261103010000_tailoring_quality_evidence.sql'], { stdio: ['ignore', 'ignore', 'inherit'] })
    execFileSync('psql', [...args, '-f', 'supabase/migrations/20261103020000_tailoring_reassignment.sql'], { stdio: ['ignore', 'ignore', 'inherit'] })
    execFileSync('psql', [...args, '-f', 'supabase/migrations/20261103030000_tailoring_stage_write_guard.sql'], { stdio: ['ignore', 'ignore', 'inherit'] })
    execFileSync('psql', [...args, '-f', 'supabase/migrations/20261103040000_tailoring_aggregate_fulfillment.sql'], { stdio: ['ignore', 'ignore', 'inherit'] })
    if (customerAppOnly) execFileSync('psql', [...args, '-f', 'supabase/migrations/20261207000000_customer_app_bills.sql'], { stdio: ['ignore', 'ignore', 'inherit'] })
    if (customerAppOnly) for (const migration of ['20261211000000_customer_app_quotes.sql', '20261212000000_customer_app_measurements.sql',
      '20261213000000_customer_app_quote_cancel.sql', '20261215000000_uk_customer_app.sql']) {
      execFileSync('psql', [...args, '-f', `supabase/migrations/${migration}`], { stdio: ['ignore', 'ignore', 'inherit'] })
    }
    if (materialDraftsOnly) execFileSync('psql', [...args, '-f', 'supabase/migrations/20261104020000_tailoring_materials_and_drafts.sql'], { stdio: ['ignore', 'ignore', 'inherit'] })
    if (materialDraftsOnly) execFileSync('psql', [...args, '-f', 'supabase/migrations/20261128000000_inventory_price_guidance.sql'], { stdio: ['ignore', 'ignore', 'inherit'] })
    if (customerMergeOnly) execFileSync('psql', [...args, '-f', 'supabase/migrations/20261126000000_merge_offline_customers.sql'], { stdio: ['ignore', 'ignore', 'inherit'] })
    execFileSync('psql', [...args, '-f', 'supabase/migrations/20261112000000_preserve_tailoring_status_on_correction.sql'], { stdio: ['ignore', 'ignore', 'inherit'] })
    if (customerTailoringOnly || financeOnly) execFileSync('psql', [...args, '-f', 'supabase/migrations/20261129000000_legacy_stock_delivery_guard.sql'], { stdio: ['ignore', 'ignore', 'inherit'] })
    if (customerTailoringOnly || financeOnly) execFileSync('psql', [...args, '-f', 'supabase/migrations/20261130000000_add_garments_to_progressed_order.sql'], { stdio: ['ignore', 'ignore', 'inherit'] })
    if (customerTailoringOnly) execFileSync('psql', [...args, '-f', 'supabase/migrations/20261221000000_offline_tailoring_due_date_quick_edit.sql'], { stdio: ['ignore', 'ignore', 'inherit'] })
    if (customerTailoringOnly) execFileSync('psql', [...args, '-f', 'supabase/migrations/20261222040000_edit_measurements_before_tailor_handover.sql'], { stdio: ['ignore', 'ignore', 'inherit'] })
    if (materialDraftsOnly) execFileSync('psql', [...args, '-f', 'supabase/migrations/20261113000000_editable_measurement_book.sql'], { stdio: ['ignore', 'ignore', 'inherit'] })
    if (sellingLengthsOnly) execFileSync('psql', [...args, '-f', 'supabase/migrations/20261104030000_fabric_selling_lengths.sql'], { stdio: ['ignore', 'ignore', 'inherit'] })
    if (financeOnly || orderMediaOnly) execFileSync('psql', [...args, '-f', 'supabase/migrations/20261104000000_offline_payment_finance.sql'], { stdio: ['ignore', 'ignore', 'inherit'] })
    if (financeOnly) execFileSync('psql', [...args, '-f', 'supabase/migrations/20261125000000_checkout_split_payments.sql'], { stdio: ['ignore', 'ignore', 'inherit'] })
    if (financeOnly) execFileSync('psql', [...args, '-f', 'supabase/migrations/20261201000000_split_saved_order_payments.sql'], { stdio: ['ignore', 'ignore', 'inherit'] })
    if (financeOnly) execFileSync('psql', [...args, '-f', 'supabase/migrations/20261202000000_correct_offline_payment_entry.sql'], { stdio: ['ignore', 'ignore', 'inherit'] })
    if (profitOnly) {
      execFileSync('psql', args, { input: `create table if not exists offline_prices(id text primary key,data jsonb not null default '{}',updated_at timestamptz);`, stdio: ['pipe', 'ignore', 'inherit'] })
      execFileSync('psql', [...args, '-f', 'supabase/migrations/20261104010000_offline_profit_costs.sql'], { stdio: ['ignore', 'ignore', 'inherit'] })
    }
    const businessDates = onlineStockOnly || scanDiscountOnly || sizeStockOnly || financeOnly || locationsOnly || customerTailoringOnly ? { status: 0 } : spawnSync(process.execPath, ['--test', '--test-concurrency=1', 'scripts/tests/offline-business-dates.test.mjs', 'scripts/tests/offline-business-dates-api.test.mjs', 'scripts/tests/offline-order-dates.test.mjs', 'scripts/tests/offline-date-reporting-ui.test.mjs', 'scripts/tests/legacy-order-date-ui.test.mjs'], { stdio: 'inherit', env: { ...process.env, TEST_DATABASE_URL: url } })
    if (businessDates.status !== 0) throw new Error('Business date tests failed')
    const customerAddresses = onlineStockOnly || scanDiscountOnly || sizeStockOnly || financeOnly || locationsOnly || customerTailoringOnly ? { status: 0 } : spawnSync(process.execPath, ['--test', '--test-concurrency=1', 'scripts/tests/offline-customer-addresses.test.mjs', 'scripts/tests/offline-customer-addresses-api.test.mjs', 'scripts/tests/offline-customer-addresses-trust.test.mjs'], { stdio: 'inherit', env: { ...process.env, TEST_DATABASE_URL: url } })
    if (customerAddresses.status !== 0) throw new Error('Customer address tests failed')
    execFileSync('psql', args, { input: `create schema storage; create table storage.buckets(id text primary key,name text,public boolean,file_size_limit bigint,allowed_mime_types text[]);
      create table storage.objects(id text primary key,bucket_id text);
      alter table storage.objects enable row level security;
      grant usage on schema storage to anon,authenticated;
      grant select,insert,update,delete on storage.objects to anon,authenticated;
      create policy test_permissive_storage on storage.objects for all to anon,authenticated using(true) with check(true);`, stdio: ['pipe', 'ignore', 'inherit'] })
    execFileSync('psql', [...args, '-f', 'supabase/migrations/20261030050000_private_catalogue_photos.sql'], { stdio: ['ignore', 'ignore', 'inherit'] })
    if (orderMediaOnly) for (const migration of [
      '20261222000000_offline_order_media_storage.sql',
      '20261222010000_guard_offline_order_media.sql',
      '20261222020000_qc_stored_photo_validation.sql',
      '20261222030000_offline_order_catalogue_photo_refs.sql',
    ]) execFileSync('psql', [...args, '-f', `supabase/migrations/${migration}`], { stdio: ['ignore', 'ignore', 'inherit'] })
    const current = checkoutOnly && !categoriesOnly && !onlineStockOnly ? { status: 0 } : spawnSync(process.execPath,
      ['--test', '--test-concurrency=1', ...(onlineStockOnly
        ? ['scripts/tests/simple-online-stock.test.mjs', 'scripts/tests/stock-editing-ui.test.mjs']
        : sizeStockOnly
        ? ['scripts/tests/offline-colour-stock.test.mjs', 'scripts/tests/stock-editing-ui.test.mjs']
        : categoriesOnly
        ? ['scripts/tests/simple-online-stock.test.mjs', 'scripts/tests/product-categories-api.test.mjs', 'scripts/tests/product-categories-sql.test.mjs', 'scripts/tests/product-categories-ui.test.mjs', 'scripts/tests/stock-editing-ui.test.mjs']
        : ['scripts/tests/simple-online-stock.test.mjs', 'scripts/tests/offline-colour-stock.test.mjs', 'scripts/tests/offline-sales.test.mjs', 'scripts/tests/offline-discounts.test.mjs', 'scripts/tests/offline-sale-api.test.mjs', 'scripts/tests/offline-discount-api.test.mjs', 'scripts/tests/product-categories-api.test.mjs', 'scripts/tests/product-categories-sql.test.mjs', 'scripts/tests/product-categories-ui.test.mjs', 'scripts/tests/stock-editing-ui.test.mjs'])],
      { stdio: 'inherit', env: { ...process.env, TEST_DATABASE_URL: url } })
    process.exitCode = current.status ?? 1
    if (process.exitCode === 0 && !onlineStockOnly) {
      if (locationsOnly) {
        execFileSync('psql', args, { input: 'truncate inventory_events, inventory_units, fc_fabrics, fabrics cascade;', stdio: ['pipe', 'ignore', 'inherit'] })
        execFileSync('psql', [...args, '-f', 'supabase/migrations/20261102010000_location_readymade_stock.sql'], { stdio: ['ignore', 'ignore', 'inherit'] })
        execFileSync('psql', [...args, '-f', 'supabase/migrations/20261102020000_offline_group_identity_cast.sql'], { stdio: ['ignore', 'ignore', 'inherit'] })
        execFileSync('psql', [...args, '-f', 'supabase/migrations/20261118000000_transferred_fabric_details.sql'], { stdio: ['ignore', 'ignore', 'inherit'] })
        const locations = spawnSync(process.execPath, ['--test', '--test-concurrency=1', 'scripts/tests/location-readymade-stock.test.mjs', 'scripts/tests/location-readymade-api.test.mjs', 'scripts/tests/offline-group-identity.test.mjs'], { stdio: 'inherit', env: { ...process.env, TEST_DATABASE_URL: url } })
        if (locations.status !== 0) throw new Error('Location readymade stock tests failed')
      }
      const checkout = financeOnly || datesOnly || locationsOnly || categoriesOnly || customerTailoringOnly ? { status: 0 } : spawnSync(process.execPath, scanDiscountOnly
        ? ['--test', '--test-concurrency=1', 'scripts/tests/team-access.test.mjs', 'scripts/tests/team-sql.test.mjs', 'scripts/tests/location-readymade-api.test.mjs', 'scripts/tests/fabric-selling-api.test.mjs', 'scripts/tests/stock-editing-ui.test.mjs']
        : editOnly
        ? ['--test', '--test-concurrency=1', '--test-name-pattern=correction|stock additions|explicit physical|completed orders|failed swaps|API|saved discount|concurrent edit', 'scripts/tests/unified-checkout.test.mjs']
        : ['--test', '--test-concurrency=1', 'scripts/tests/unified-checkout.test.mjs', 'scripts/tests/unified-checkout-ui.test.mjs', 'scripts/tests/product-categories-ui.test.mjs', 'scripts/tests/product-categories-api.test.mjs', 'scripts/tests/measurement-reading.test.mjs', 'scripts/tests/measurement-reader-ui.test.mjs', 'scripts/tests/checkout-customer-discount.test.mjs', 'scripts/tests/stitching-material-ui.test.mjs', 'scripts/tests/team-access.test.mjs', 'scripts/tests/team-sql.test.mjs', 'scripts/tests/price-tag-pdf.test.mjs', 'scripts/tests/catalogue-photo-storage.test.mjs', 'scripts/tests/catalogue-photo-sql.test.mjs'], { stdio: 'inherit', env: { ...process.env, TEST_DATABASE_URL: url } })
      process.exitCode = checkout.status ?? 1
      if (scanDiscountOnly && process.exitCode === 0) {
        const discountApi = spawnSync(process.execPath,         ['--test', '--test-name-pattern=discount configuration|discount management|quote service|employee quote authorization|employee discounts still reject', 'scripts/tests/offline-discount-api.test.mjs'], { stdio: 'inherit', env: { ...process.env, TEST_DATABASE_URL: url } })
        process.exitCode = discountApi.status ?? 1
        if (process.exitCode === 0) {
          const orderScans = spawnSync(process.execPath, ['--test', '--test-name-pattern=stocked SKU scans|generic SKU|physical order scans|scanner uses fixed', 'scripts/tests/fabric-selling-ui.test.mjs'], { stdio: 'inherit', env: { ...process.env, TEST_DATABASE_URL: url } })
          process.exitCode = orderScans.status ?? 1
          if (process.exitCode === 0) {
            const customerNames = spawnSync(process.execPath, ['--test', '--test-concurrency=1', '--test-name-pattern=customer name|tailoring reads|queue reads|shared projection',
              'scripts/tests/checkout-customer-discount.test.mjs', 'scripts/tests/customer-tailoring-ui.test.mjs', 'scripts/tests/tailoring-read-api.test.mjs'],
              { stdio: 'inherit', env: { ...process.env, TEST_DATABASE_URL: url } })
            process.exitCode = customerNames.status ?? 1
          }
        }
      }
      if (process.exitCode === 0 && sellingLengthsOnly) {
        const sellingLengths = spawnSync(process.execPath, ['--test', '--test-concurrency=1',
          'scripts/tests/fabric-selling.test.mjs', 'scripts/tests/fabric-selling-sql.test.mjs', 'scripts/tests/fabric-selling-api.test.mjs',
          'scripts/tests/fabric-selling-ui.test.mjs', 'scripts/tests/unified-checkout-ui.test.mjs', 'scripts/tests/price-tag-pdf.test.mjs'],
          { stdio: 'inherit', env: { ...process.env, TEST_DATABASE_URL: url } })
        process.exitCode = sellingLengths.status ?? 1
      }
      if (process.exitCode === 0 && financeOnly) {
        const finance = spawnSync(process.execPath, ['--test', '--test-concurrency=1',
          ...(profitOnly ? ['scripts/tests/offline-profit.test.mjs', 'scripts/tests/offline-profit-sql.test.mjs', 'scripts/tests/offline-profit-ui.test.mjs'] : []),
          'scripts/tests/offline-payment-finance-sql.test.mjs', 'scripts/tests/offline-payment-finance-api.test.mjs',
          'scripts/tests/offline-payment-finance-ui.test.mjs', 'scripts/tests/offline-order-dates.test.mjs',
          'scripts/tests/offline-date-reporting-ui.test.mjs'],
          { stdio: 'inherit', env: { ...process.env, TEST_DATABASE_URL: url } })
        process.exitCode = finance.status ?? 1
      }
      if (process.exitCode === 0 && customerTailoringOnly) {
        const customerTailoring = spawnSync(process.execPath, orderMediaOnly
          ? ['--test', '--test-concurrency=1', 'scripts/tests/offline-order-media.test.mjs', 'scripts/tests/offline-order-media-sql.test.mjs']
          : ['--test', '--test-concurrency=1',
          ...(customerAppOnly ? ['scripts/tests/customer-app-bills-sql.test.mjs', 'scripts/tests/customer-app-uk-sql.test.mjs', 'scripts/tests/customer-app-uk.test.mjs', 'scripts/tests/customer-tailoring-ui.test.mjs'] : []),
          ...(customerMergeOnly ? ['scripts/tests/customer-merge-sql.test.mjs'] : []),
          ...(materialDraftsOnly ? ['scripts/tests/customer-shared-phone-sql.test.mjs', 'scripts/tests/inventory-price-guidance-sql.test.mjs', 'scripts/tests/tailoring-material-drafts-sql.test.mjs', 'scripts/tests/tailoring-material-drafts-ui.test.mjs', 'scripts/tests/tailoring-material-drafts-api.test.mjs'] : []),
          'scripts/tests/customer-tailoring-sql.test.mjs', 'scripts/tests/customer-tailoring-api.test.mjs', 'scripts/tests/tailoring-read-api.test.mjs'],
        { stdio: 'inherit', env: { ...process.env, TEST_DATABASE_URL: url } })
        process.exitCode = customerTailoring.status ?? 1
      }
      if (process.exitCode === 0 && !unifiedOnly) {
        const skus = spawnSync(process.execPath, ['--test', '--test-concurrency=1', 'scripts/tests/online-sku-master.test.mjs', 'scripts/tests/online-sku-sql.test.mjs', 'scripts/tests/tailor-firestore-export.test.mjs', 'scripts/tests/tailor-firebase-preview.test.mjs', 'scripts/tests/tailor-product-images.test.mjs', 'scripts/tests/tailor-production-costing.test.mjs', 'scripts/tests/tailor-production-costing-api.test.mjs', 'scripts/tests/tailor-production-costing-sql.test.mjs', 'scripts/tests/tailor-production-costing-ui.test.mjs', 'scripts/tests/tailor-independent-workflows-sql.test.mjs', 'scripts/tests/tailor-independent-workflows-api.test.mjs', 'scripts/tests/tailoring-stock-api.test.mjs', 'scripts/tests/tailoring-stock-ui.test.mjs', 'scripts/tests/tailor-replica-ui.test.mjs', 'scripts/tests/tailor-replica.test.mjs', 'scripts/tests/tailor-replica-api.test.mjs', 'scripts/tests/tailor-replica-sql.test.mjs'], { stdio: 'inherit', env: { ...process.env, TEST_DATABASE_URL: url } })
        process.exitCode = skus.status ?? 1
      }
      if (process.exitCode === 0 && !unifiedOnly) {
        const floorRetirement = spawnSync(process.execPath, ['--test', '--test-concurrency=1', 'scripts/tests/tailor-floor-retirement.test.mjs', 'scripts/tests/tailor-floor-retirement-sql.test.mjs', 'scripts/tests/tailor-floor-ui-retirement.test.mjs', 'scripts/tests/production-line-retirement.test.mjs'], { stdio: 'inherit', env: { ...process.env, TEST_DATABASE_URL: url } })
        process.exitCode = floorRetirement.status ?? 1
        if (process.exitCode === 0) {
          const retirement = spawnSync(process.execPath, ['--test', '--test-concurrency=1', 'scripts/tests/franchise-retirement.test.mjs', 'scripts/tests/franchise-retirement-sql.test.mjs', 'scripts/tests/all-inventory-removal.test.mjs'], { stdio: 'inherit', env: { ...process.env, TEST_DATABASE_URL: url } })
          process.exitCode = retirement.status ?? 1
        }
    }
    }
  }
} finally {
  if (started) execFileSync('pg_ctl', ['-D', directory, '-m', 'immediate', '-w', 'stop'], { stdio: 'ignore' })
  rmSync(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
}