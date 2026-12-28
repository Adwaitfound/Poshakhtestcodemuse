# Tailor Floor Inventory Workflow

**Archived:** the Readymade Tailor Floor is retired. Its page redirects home
and its APIs reject requests. The instructions below describe historical
behavior, not the current app. See [retirement instructions](./README.md#readymade-tailor-floor-retirement).
Master Offline customer stitching and stage QC are unaffected.

## Current Workflow

- Configure each Inventory outfit in **Stock > Recipes**: fabric, metres per outfit, and tailoring cost. Saving a recipe assigns its estimated outfit cost. Product pickers show thumbnails.
- Shopify and Amazon merchant-fulfilled imports reserve demand without changing physical stock. Shortages create linked Tailor Floor tasks. Amazon FBA keeps its separate stock bucket.
- New Shopify shortage tasks first appear in **Tasks > Shopify · Awaiting Approval**, with order, outfit, size, and shortage quantity. Admin approval activates the saved task; it does not complete tailoring, issue fabric, or receive stock. Staff cannot start unapproved requests. Approval rechecks the order and available allocation; cancellations, fulfilled orders, or replenished stock close unnecessary requests. Increased shortage quantities require fresh approval, while repeat imports and approval retries do not duplicate work. Existing active tasks and Amazon/Myntra workflows are unchanged.
- Inventory outfit cards prioritize **Available** stock. Item details, Tailor **Stock > Availability**, and online barcode details show per-size **Physical / Reserved / Available** counts and the order numbers holding stock. Unmade demand is labelled **awaiting production**, not physical stock.
- Every queued task has admin **Edit** and **Delete** controls, including Shopify requests awaiting approval. Edit opens the existing task form with Save/Cancel. Manual tasks can change product, size, quantity, work type, platform, order, assignee and priority. Linked order/cutting tasks allow assignee/priority edits; source quantities and cutting details stay protected, with Shopify product corrections handled separately. Delete requires confirmation and removes the task from the active queue without cancelling the customer order or releasing its reservation. An audited dismissal is retained, repeat imports cannot recreate that demand task, and stale Start actions cannot revive it. Started work cannot be edited/deleted through these controls.
- Shopify awaiting-approval rows have a **Change product** pencil button. Choose an inventory outfit in the searchable picker and Save, then approve the recalculated request separately. Cancel leaves the mapping unchanged. Corrections apply only to that order/product/size, persist through repeat imports, retain an audit on the old request, and do not change the original Shopify import. The complete reserved line is remapped, not just its shortage. Free stock can remove the production request entirely; corrections are blocked after approval, production or dispatch starts.
- Manually numbered Shopify/Amazon QC receipts hold their accepted pieces even before order import. Matching imports do not double-reserve them. Dispatch cannot consume another order's allocation; direct manual balance reductions and transfers cannot reduce stock below its held quantity. Partial dispatch keeps the remainder reserved.
- Manual Orders also register demand. Their fabric-cut checkbox has been removed; order status alone does not dispatch stock. Confirm physical dispatch in **Stock > Dispatch**.
- A submitted **Cut** or **Both** production log issues fabric atomically. The issue occurs at log submission, not when a worker presses Start. Blank actual usage uses a clearly recorded recipe estimate; measured usage overrides it in Add Batch.
- **Cut** creates linked Stitch tasks. Stitch submissions require the cutting batch and do not deduct fabric again. Approve cutting proof before stitched QC.
- Approved **Both/Stitch** QC receives the accepted quantities once and records actual fabric plus labour cost. Production Line mirrors show progress and cannot receive the same batch again.
- Shopify/Amazon warehouse outfits leave stock only on full platform fulfillment/shipping or an explicit partial/full dispatch confirmation. Cancellation releases pending demand, not physical stock.
- Online barcode **Mark sold** cannot bypass Floor Inventory dispatch. Online barcode status says **In warehouse**, not saleable availability; FC barcode sales keep their existing workflow.
- Myntra QC still creates/reuses the order number and atomically receives then dispatches accepted pieces, labelled **Assumed dispatched at QC**.
- Saved, unstarted Myntra tasks appear automatically in **Stock > Dispatch > Myntra · Pending Orders**, with order/style/size/quantity filled in. Lines for the same order share one Dispatch button; repeated product/size quantities are combined when checking available stock. Dispatch fulfills every eligible line atomically from free finished stock, completes those tasks, and does not issue fabric or invent production. A shortage rolls back the entire dispatch. Registered orders stay in the existing order list; orders with started production, Stitch work, or an earlier QC dispatch cannot use this shortcut. The separate manual form remains for orders not entered as tasks.
- Corrections reverse a specific new dispatch once, require a reason, and prevent automatic re-dispatch until manually confirmed.
- Inventory-linked production quantities, recipes and cost snapshots are immutable. Photos/date can be corrected; rejected QC can be approved after rework. Accepted stock cannot be unapproved or its audit log deleted.

## Activation And Cutover

Migration: `supabase/migrations/20261006010000_tailor_inventory_workflow.sql`.

Applied to the linked Supabase project on 2026-10-05 UTC. Existing fabric and finished-stock checksums were unchanged; 874 historical platform orders were marked legacy. Historical ledger approvals/edits never create stock movements.

Do not blindly push other pending migrations. Unfinished pre-cutover orders that were already deducted require reconciliation of their opening physical balances; the migration does not reverse historical deductions. Imported Stitch tasks without a new linked cutting batch also require opening-work reconciliation before use in the new inventory workflow. Do not fabricate a new cut simply to make those tasks pass.

The reservation and stock-availability frontend/API were deployed to production on 2026-10-06. Future source changes still require a separate frontend/webhook deployment; database activation alone does not update deployed importers.

`supabase/migrations/20261006040000_tailor_stock_commitments.sql` was applied on 2026-10-06 in a guarded transaction. Physical stock checksums and stock-event counts were unchanged. It adds the service-only commitment view and snapshot RPC, direct-write protection, and allocation-aware shortage calculations.

`supabase/migrations/20261006050000_tailor_myntra_task_dispatch.sql` was applied on 2026-10-06 in a guarded transaction with physical stock and stock-event counts unchanged. Its queue and atomic task dispatch RPC are service-only. It adds no opening stock movements. Frontend/API rollout is separate from database activation.

`supabase/migrations/20261006060000_tailor_shopify_task_approval.sql` was applied on 2026-10-06 in a guarded transaction. Physical stock, stock-event counts, and existing task documents were unchanged. New Shopify shortages use `awaiting_approval`; the service-only approval RPC records the admin and reviewed quantity before changing status to `pending`. Migration replay is tested. Existing tasks are not held retroactively.

`supabase/migrations/20261006080000_tailor_shopify_product_correction.sql` was applied on 2026-10-06 in a guarded transaction; stock, events, task documents and reservations were unchanged. The service-only correction RPC records the per-order override, recalculates reservations and retains approval-first behavior. Approval uses already-matched lines so overrides cannot be applied twice. Replay, merging, repeated corrections, stale quantities, fulfilled orders and started work are tested.

`supabase/migrations/20261006090000_tailor_task_management.sql` was applied on 2026-10-06 with stock/event/task/reservation checks unchanged. Task management is admin-only at the API and service-only in the database. Deleted-task audits cannot be removed or edited; the legacy task DELETE endpoint uses the same audited operation.

## Live Floor Timing And Priority

- Each Live piece shows its platform, order number, and an elapsed clock from its recorded Start time. Missing historical start times are shown as not recorded.
- Admin Live supports grid and horizontally scrollable carousel views. View preference is saved on the device. The grip handle reorders tasks within a tailor; tasks with multiple pieces move together. Arrow keys on the handle provide the same priority controls.
- Priority order is saved as one `config/live-priority` document. Reordering does not change quantities, task assignment, or stock. Staff work-progress permissions remain unchanged.
- Live submissions retain earliest start, submission time, and individual piece starts. Detailed Ledger shows production duration and the duration from Live start to QC-approved floor handover. This is floor delivery, not carrier-confirmed customer delivery; Shopify/Amazon shipping and Myntra assumed dispatch remain separate stock events.
- `20261006020000_tailor_live_handover_timing.sql` stamps the first handover inside the locked QC transaction. Approval retries, repeated migration application, and later ledger edits preserve it. No historical dates or stock balances are backfilled.

## Ledger QC Review

- Ledger opens in detailed view. Pending/rejected production entries have a visible Approve button with confirmation; no action menu is needed for approval. Include earlier dates when reviewing older pending entries.
- `20261006030000_tailor_floor_cached_list_data.sql` was applied on 2026-10-06. It caches photo-free Ledger metadata on writes and backfills existing metadata without changing original photos or stock. Run this migration in a transaction; it locks the list view before its underlying table to avoid concurrent-read deadlocks.
- History uses 200-row keyset pages from the cached list view. Full QC photos are fetched only for a specific entry when requested.

## Database Read Load

- Admin and staff task screens request only pending, rejected, in-progress and awaiting-approval tasks. Ledger history remains available separately.
- Tasks and Floor Inventory operations refresh at most once per minute; stock availability refreshes every 30 seconds. Hidden tabs do not poll, overlapping reads are blocked, and failures back off up to five minutes. User-action refreshes remain immediate.
- `20261006070000_tailor_active_task_read_index.sql` was applied on 2026-10-06. It indexes active tasks without changing stored documents or stock. The production query plan confirms use of this index; full Ledger reads keep their photo-free cached view.
- Reload existing app tabs after deployment so they stop running the old high-frequency polling code. Disk IO credit recovery still depends on total project traffic; no compute upgrade was made.

## Automated Validation

Run `npm test` with Node and native PostgreSQL tools (`initdb`, `pg_ctl`, `psql`) on PATH. It creates a disposable database on localhost:55440 and cleans it up. No real products/orders are used. Do not substitute a production database URL.

Sixty-four tests cover fabric issue and barcode quantities, cost snapshots, Cut/Stitch linkage, quantity caps, atomic rollback, submission/approval/dispatch retries, conflicting retries, order reservations, resync of partially produced demand, cancellation including Shopify mapper propagation, legacy protection, Myntra matching and multi-outfit cost, dispatch reversal, database access restrictions, Live duration/order calculations, stock-neutral priority persistence, protected handover timestamps, synchronized photo-free metadata, migration replay, paged Ledger reads, and on-demand QC photos. Commitment checks cover one physical piece held for an order, manually numbered QC/import matching, blocked unrelated dispatch and manual edits, allocation-aware shortages, partial dispatch authorization cleanup, authenticated snapshot reads and missing-migration failures, and online barcode dispatch bypass prevention while preserving FC sales. Myntra shortcut checks cover authoritative saved task details, grouped multi-line fulfillment, retry protection, atomic shortage rollback, exclusion of started work and QC-dispatched orders, registered-order deduplication, and admin-only API/database access. Shopify checks cover awaiting approval, progress/production bypass protection, stock-neutral activation, retries, changed quantities, stock replenishment, stale shipped orders, cancelled-request restart protection, admin-only approval, and unaffected Amazon/available-stock paths. Read-load checks cover active-task filtering, hidden tabs, overlapping requests, normal refresh spacing, capped failure backoff and stock-neutral index replay. Product correction checks cover authorization, validation, stock-neutral remapping, repeat imports, correct approval after mapping collisions, merged demand, repeated corrections and rejection of fulfilled or started work. Task management checks cover admin-only editing/deletion, input validation, stock-neutral edits, linked-field protection, audited/idempotent deletion, stale starts, audit deletion protection and repeat-import dismissal. Expected rejected transactions print SQL errors but their tests pass.

Local browser checks cover thumbnail selection/search/empty states, recipe/material views, and Stock tabs at desktop/mobile widths. API checks require anonymous 401 and staff-role 403 for recipe edits, dispatch and QC, with staff inventory reads allowed. Full repository TypeScript/lint still has unrelated baseline failures; scope changed workflow modules separately.

Availability browser checks verified the real Barcode Test 1 M balance (7 physical, 2 reserved, 5 available for orders 5671/5678) and a mocked one-piece hold (1/1/0 with quick removal disabled). The availability table fits desktop and 390px mobile widths. The existing Inventory toolbar has unrelated mobile overflow, and the scanner has existing TypeScript diagnostics outside the availability additions.

## Trial Checklist

1. Use a dedicated test outfit/fabric with known opening balances and configure its recipe.
2. Submit a Both batch: fabric decreases; finished stock stays unchanged before approval. Replaying its submission must not issue fabric again.
3. Approve QC twice: only the first approval receives stock. Check the ledger's per-outfit cost and read-only Production Line mirror.
4. Confirm a Shopify/Amazon test dispatch twice: only the first dispatch deducts outfits. A partial dispatch leaves the remainder pending.
5. Submit a Myntra test batch with a unique order number: approved pieces receive and immediately dispatch, leaving no additional finished stock. Check order items and dispatch basis.
6. Reverse a test dispatch with a reason and verify only one restoration. Historical records must remain stock-neutral.
7. With one piece and two orders, only the allocated order may dispatch. Cancelling that order releases its hold without increasing physical stock; the other order can then use the piece.

# Legacy Logger Reference

## Pre-Deployment Setup

### 1. Supabase Database Migration

Execute the SQL migration to create the 3 tables:

```bash
# Option A: Via Supabase Dashboard
1. Go to https://app.supabase.com
2. Select your project
3. Navigate to SQL Editor
4. Copy content from: migrations/create_tailor_production_tables.sql
5. Paste and execute

# Option B: Via psql CLI
psql -h db.supabase.co -U postgres -d postgres -f migrations/create_tailor_production_tables.sql
```

### 2. Verify Tables Created

In Supabase dashboard, you should see:

- ✓ tailor_work_assignments
- ✓ tailor_output_logs
- ✓ tailor_output_items

## Testing Workflow

### Test 1: Admin Assigns Fabric

**URL**: https://app.poshakhfabrics.com/readymade/tailor-production
**Step 1**: Click **"Assign Fabric"** tab
**Step 2**: Fill form:

- Tailor: Sajid
- Product: (select from dropdown)
- Fabric SKU: (select from dropdown)
- Quantity: 5.5
- Price: 250 (default)

**Step 3**: Click **"✓ Assign Fabric"**
**Expected**: ✅ Message appears, form clears

**Verify**:

- Open Supabase → tailor_work_assignments
- New row should exist with tailor_name="Sajid", status="assigned"

### Test 2: Tailor Views Assignments

**URL**: https://app.poshakhfabrics.com/readymade/tailor-production
**Step 1**: Click **"My Work"** tab
**Expected**: Card shows the assignment from Test 1

- Shows fabric SKU
- Shows quantity (5.5)
- Shows price (250)
- Shows date assigned

### Test 3: Tailor Logs Production

**Step 1**: Click **"Log Production"** on the card
**Step 2**: Form opens with fields:

- Date: (today's date default)
- Total Pieces: (calculated from sizes)
- Size breakdown:
  - M: Qty 2
  - L: Qty 3

**Step 3**: Click **"✓ Submit Production Log"**
**Expected**: ✅ Message, returns to My Work tab

**Verify**:

- Open Supabase → tailor_output_logs
- New row exists with status="submitted"
- Open tailor_output_items
- 2 item rows exist (sizes M and L)

### Test 4: Admin Reviews Approval Queue

**Step 1**: Click **"Approval Queue"** tab
**Step 2**: Should see tile with:

- Tailor name (Sajid)
- Total pieces (5)
- Total cost (calculated: 5 × 250 = 1250)
- Status badge (submitted)
- Approve / Reject buttons

### Test 5: Admin Approves Production

**Step 1**: Click **"✓ Approve"** button on tile
**Step 2**: Confirm dialog appears
**Step 3**: Click confirm
**Expected**: ✅ Tile status changes to "approved", tile may disappear from submitted filter

**Verify - Most Important**:

- Open Supabase → tailor_output_logs
- Log status changed to "approved" ✓
- Open inventory table
- Check fabric_sku row: **quantity should be REDUCED by 5.5** ✓
  - This confirms fabric was properly deducted

### Test 6: Filter Approved Logs

**Step 1**: Click **"APPROVED"** button in Approval Queue
**Expected**: Tile from Test 5 now appears with status "approved" badge

### Test 7: Admin Rejects Production

**Step 1**: In Approval Queue, set filter to **"SUBMITTED"**
**Step 2**: Assign and log production again (Tests 1-3)
**Step 3**: Click **"✕ Reject"** on new tile
**Step 4**: Confirm dialog
**Expected**: ✅ Status changes to "rejected"

**Verify**:

- Open tailor_output_logs
- Log status = "rejected" ✓
- Inventory **NOT changed** (fabric still available) ✓

## Common Issues & Fixes

### Issue: "No assigned work yet"

**Cause**: No assignments created
**Fix**: Complete Test 1 first

### Issue: Products/Fabrics not showing in dropdowns

**Cause**: Inventory catalog empty
**Fix**:

1. Check inventory table has products/fabrics
2. Verify API endpoint `/api/inventory/catalog` returns data
3. Test in browser: `https://app.poshakhfabrics.com/api/inventory/catalog`

### Issue: Approval fails with error

**Cause**: Inventory table structure mismatch
**Fix**:

1. Check inventory table has columns: `sku`, `quantity`
2. Verify product_id in assignment matches inventory SKU
3. Check Supabase RLS policies allow PATCH operations

### Issue: Components not loading

**Cause**: Cache/build issue
**Fix**:

1. Hard refresh: Cmd+Shift+R (Mac) or Ctrl+Shift+R (Windows)
2. Clear browser cache
3. If persists, check browser console for errors (F12)

## Database Reference

### tailor_work_assignments

```sql
SELECT * FROM tailor_work_assignments
WHERE tailor_name = 'Sajid'
ORDER BY date_assigned DESC;
```

### tailor_output_logs with Details

```sql
SELECT
  l.id,
  l.assignment_id,
  a.tailor_name,
  l.total_pieces,
  l.total_cost,
  l.status,
  l.date_completed
FROM tailor_output_logs l
JOIN tailor_work_assignments a ON l.assignment_id = a.id
ORDER BY l.created_at DESC;
```

### Check Fabric Deduction

```sql
-- Before approval
SELECT id, sku, quantity FROM inventory WHERE sku = 'FAB-001';

-- Approve production log
PATCH /api/readymade/tailor/log-output/{log_id}/approve

-- After approval
SELECT id, sku, quantity FROM inventory WHERE sku = 'FAB-001';
-- quantity should be REDUCED
```

## API Testing (Postman / curl)

### Assign Fabric

```bash
curl -X POST https://app.poshakhfabrics.com/api/readymade/tailor/assign \
  -H "Content-Type: application/json" \
  -d '{
    "tailor_name": "Sajid",
    "product_id": "uuid-here",
    "fabric_sku": "FAB-001",
    "fabric_quantity_assigned": 5.5,
    "price_per_piece": 250
  }'
```

### Get Assignments

```bash
curl https://app.poshakhfabrics.com/api/readymade/tailor/my-assignments?tailor_name=Sajid&status=assigned
```

### Log Production

```bash
curl -X POST https://app.poshakhfabrics.com/api/readymade/tailor/log-output \
  -H "Content-Type: application/json" \
  -d '{
    "assignment_id": "uuid-here",
    "date_completed": "2024-01-20",
    "total_pieces": 5,
    "items": [
      { "size": "M", "quantity": 2, "photo_url": "https://..." },
      { "size": "L", "quantity": 3, "photo_url": "https://..." }
    ]
  }'
```

### Approve Production

```bash
curl -X PATCH https://app.poshakhfabrics.com/api/readymade/tailor/log-output/uuid-here/approve
```

## Monitoring

### Active Production Queue

```sql
SELECT
  a.tailor_name,
  a.fabric_sku,
  a.fabric_quantity_assigned,
  COUNT(l.id) as "submitted_logs"
FROM tailor_work_assignments a
LEFT JOIN tailor_output_logs l ON l.assignment_id = a.id AND l.status = 'submitted'
GROUP BY a.tailor_name, a.fabric_sku, a.fabric_quantity_assigned;
```

### Approval History

```sql
SELECT
  tailor_name,
  COUNT(*) as total,
  COUNT(CASE WHEN status = 'approved' THEN 1 END) as approved,
  COUNT(CASE WHEN status = 'rejected' THEN 1 END) as rejected,
  COUNT(CASE WHEN status = 'submitted' THEN 1 END) as pending
FROM tailor_output_logs l
JOIN tailor_work_assignments a ON l.assignment_id = a.id
GROUP BY tailor_name;
```

---

**Next**: Run Tests 1-7 above to validate full workflow end-to-end
