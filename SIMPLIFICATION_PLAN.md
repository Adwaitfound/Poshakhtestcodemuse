# App Simplification Plan

## Goal

Make the live Next.js/Supabase app easier to change and lighter to load and operate, while preserving current inventory, order, franchise, finance, barcode, and Tailor Floor behavior. Reduce duplicated implementations and unnecessary data reads; do not remove safeguards merely to reduce code.

**Non-negotiable business requirement:** **Master Offline** contains **Poshakh FC offline** and **Poshakh BR offline**. Their non-Readymade inventory is managed separately, and each has its own billing identity/number series. FC and BR share one Readymades catalogue **and one on-hand quantity**; this must be represented once, not as two independently decrementable copies. A barcode sale decrements that shared Readymades quantity once but creates a bill in the selling store's series. Online Readymade order handling remains a separate workflow unless explicitly reconciled with this shared offline pool.

## Scope And Constraints

- Target the production Next.js app at `poshakh-nextjs`. The workspace also contains a separate legacy Vite/Firebase app; do not refactor or deploy that app as part of this plan.
- The Next app's worktree already contains extensive uncommitted changes across Finance, FC, Inventory, Orders, auth, migrations, and Tailor Floor. Before implementation, classify the existing diffs and work with them. Do not reset, stage, or overwrite unrelated work.
- Treat database stock, order reservations, production approvals, access control, and audit history as invariants. No data deletion, stock rewrite, schema consolidation, or production migration without a separately reviewed proposal and before/after checks.
- Local implementation is complete for the first barcode billing slice. Two additive production migrations are applied under before/after guards; the application deployment is still pending reconciliation and final release checks.

## Evidence So Far

- Main data bootstrap in `src/app/page.tsx` loads six datasets at once, including up to 5,000 orders and 500 Production Line rows, and passes shared reload behavior to several tabs.
- Large UI modules include `src/components/Orders.tsx` (3,068 lines), `src/components/readymade/TailorFloorDashboard.tsx` (3,718), `src/components/Inventory.tsx` (1,766), `src/components/ProductionLine.tsx` (1,699), and `src/components/Finance.tsx` (1,664). File size is a signal for investigation, not a mandate to split everything.
- There are 48 API route handlers. Inventory routes repeat Supabase service-client creation and session checks with small but meaningful differences.
- Tailor Floor has a consolidated floor API, but older task/assignment/approval/logger pages still reference separate API routes. These routes are not safe to remove until those screens and their behavior are migrated or explicitly retired.
- Barcode units track physical locations (`online`, `fc`, `franchise`, and others), and FC has its own order-entry/billing fields such as `totalBill`. However, the barcode detail action `Mark sold` currently posts a `sold` inventory event; the inspected event path does not create a customer bill or explicitly select a store billing account. Treat barcode-to-bill routing as a functional gap to resolve before simplifying or retiring scanner paths.
- The workflow suite originally passed 64 tests at baseline; the latest local run passes **106 disposable-database/API tests**, including store/franchise bills, external transfers, partial rolls, shared customer tags, barcode conversion, receipt quarantine, and stock-reservation invariants.

## Execution Baseline (2026-10-12)

- `npm test`: **64 passed, 0 failed** against the disposable PostgreSQL database (23.7 seconds). Expected rejected-transaction messages appeared during negative tests.
- Full `npx tsc --noEmit --incremental false`: **95 diagnostics** across the current worktree, including barcode/scanner, inventory APIs, FC, and other changed files. This is the current baseline, not evidence that these errors are all newly introduced or all safe to ignore. Capture and classify them before code refactors; use focused diagnostics/tests for each slice.
- The existing worktree has extensive tracked and untracked changes. The tracked diff alone reports 42 files, approximately 5,078 insertions and 1,108 deletions; it excludes untracked files. No existing changes were modified during baseline capture.
- Baseline bundle size, initial request count/bytes, startup timing, and production barcode checkout were **not measured** yet.
- BR is now a first-class local API/reporting/barcode location. Production schema has an FC-defaulted `fc_fabrics.store_id` partition, separate `fc` and `br` bill counters, and a server-only branch checkout RPC. Existing rows stay FC; branch bill counters start at 1.
- The scanner's barcode **Mark sold** calls the inventory-event path; it does not create a bill. The inspected schema has inventory location/event identity, but no confirmed store-specific barcode bill contract. No real barcode sale was performed.
- The user confirmed the hierarchy and intent (2026-10-12): Master Offline has FC and BR child stores; non-Readymade stock is managed separately; Readymades catalogue and on-hand quantity are shared; billing is separate. The identifiers `fc` and `br` represent separate offline bill/store contexts; `online` stays separate from that parent/child billing hierarchy. Existing FC catalog/stock synchronization uses `fc_fabrics`; online uses `fabrics`. No BR-specific catalog/aggregate stock source or BR billing implementation was found.
- Online outfits are deliberately blocked from direct barcode stock-out; the UI routes them through Tailor Floor dispatch so reservations and online aggregate stock stay synchronized. The barcode billing flow must preserve that rule unless the user explicitly chooses an online manual-sale path.
- Read-only production audit (2026-10-12): `fc_fabrics` 82 rows; `offline_orders` 29 legacy FC bills and 0 BR bills; `inventory_units` 267 FC, 49 online, 8 franchise; 14 Tailor stock events; 27 reservations; 59 non-fabric shared catalog products. A second aggregate-only audit found 67 active FC barcode units without a `fabrics` match and 37 shared product/size pairs where active barcode units exceed the corresponding `fabrics.stockBreakdown` quantity. No production data was changed.
- The current shared-stock implementation uses `fabrics.stockBreakdown`, and the existing reservation guard protects online commitments. Local migrations add FC/BR stock partitioning to `fc_fabrics`, two store bill counters, and an atomic sale RPC. Local code wires branch selection, bill history, per-piece barcode checkout, QR + linear labels, branch-scoped unit lookup/reporting, branch-owned stock sales, and blocks direct unbilled FC/BR stock-outs.
- Migration `20261012000000_master_offline_branch_inventory.sql` and `20261012010000_master_offline_readymade_billing.sql` are **applied in production** inside one transaction (5s lock timeout, 30s statement timeout). Before/after checksums confirmed no changes to fabrics stock, FC stock JSON, offline bills, barcode units/events, reservations, or Tailor stock events. No sales/labels were registered.
- Latest local workflow suite: **79 passed, 0 failed**. Changed-file diagnostics report no errors. Full-project TypeScript still reports dirty-worktree baseline errors; a few existing errors touch scanner/FC modules.
- Master Offline load investigation: `offline_orders` was 12.8 MB for 29 records; about 9.6 MB was trial images, 1.3 MB QC images, and 0.97 MB payment proofs. The old list projection timed out at 11 seconds on five rows and 20 seconds with scalar-only fields.
- Migration `20261012020000_offline_order_cached_list_data.sql` is applied: insert/update maintains a photo-free `list_data` projection while preserving full order JSON. The same 29-row cached list query now returns HTTP 200 in 2.6 seconds at 28 KB. Full page load has not been re-benchmarked.
- The exact branch-filtered FC list query returns existing production rows: 82 FC inventory records, 81 with stock. Master Offline now surfaces the selected branch's row count and any stock-list load error.
- Shared offline customers are reused by exact phone/name, tagged with `createdFromStore` and `storeTags` (`fc`/`br`); both custom and Readymade orders keep the customer ID and store ID. Customer cards display branch tags. Admin Master Offline now renders as a standalone shell with a single “Main app” exit; FC-role users retain one logout.
- Shared Readymade catalog visibility fix: `/api/fc/readymade` now retains entries with positive size breakdown or positive JSONB `stockBreakdown.quantity`. Production has 44 products with positive size stock, 8 quantity-stock products, and 12 empty products. A mocked mobile browser check confirmed quantity-based stock appears in the list.
- Production post-migration check: 82 FC stock rows defaulted to `fc`, 0 BR stock rows, separate FC/BR bill counters at 0, and the checkout RPC is present. No sales or labels were registered.

**Pre-rebuild production baseline:** the original branch/cache schema is applied; app code is not deployed. The 2026-10-12 production audit found 37 shared product/size pairs with more active barcode units than `stockBreakdown`, and 67 active FC units without a `fabrics` match; a follow-up join shows 25 link to FC branch rows and 42 match neither stock table. Exact-name matching found no safe mappings for those 42. Do not auto-adjust stock or guess mappings. The checkout rejects unlinked/wrong-location barcodes and stock below online commitments; reconcile ambiguous rows before considering all historical inventory complete.

## Work Sequence

### 0. Establish A Safe Baseline

1. Record `git status` and the existing diff without modifying it; separate current user changes from each proposed simplification slice.
2. Run the disposable PostgreSQL workflow tests, scoped TypeScript diagnostics, and existing production checks. Record pre-change results, API request counts, initial load timing, and representative page/chunk sizes.
3. Capture read-only database invariants for physical stock, stock events, reservations, active tasks, and approved production. Do not use production rows as test fixtures.

**Gate:** If a baseline is failing, classify existing failures before changing code. No behavior refactor starts without a reproducible check for its owning feature.

### 1. Lock The Offline Store And Shared Catalogue Contract

1. Represent **Master Offline** as the parent grouping with FC and BR child store IDs and separate bill counters/series. Keep non-Readymade stock ledgers separate. Represent Readymades with one authoritative shared catalogue and on-hand quantity visible to both child stores; do not copy that quantity into two counters that can diverge or oversell.
2. Define the minimum bill record for each offline child: child store ID, independent bill number/series, timestamp, cashier, customer/phone if required, line items, quantity/size, unit price, discounts/tax, payment method and amount, and return/correction linkage. Confirm whether any tax/payment/receipt rules differ between FC and BR.
3. Make checkout explicitly select FC or BR and validate scanned barcode/location eligibility. For Readymades, atomically lock/decrement the shared quantity exactly once and save the bill under the selected store's series. For non-Readymade merchandise, change only that store's stock. Retain physical barcode location/movement history even where the Readymades balance is shared; define whether inter-store movement is required before a barcode can be sold from the other branch.
4. Make receipt/history, duplicate-scan prevention, returns/refunds, and reporting filter by the offline child store ID. Preserve existing FC custom tailoring orders as a separate workflow unless the user explicitly wants them combined with retail barcode bills.
5. Keep online Readymade orders and stock separate from Master Offline billing. Online outfits are already blocked from direct barcode stock-out; any change to that rule needs its own order-reservation design and explicit approval.
6. Map historical sales and existing bill numbering before adding constraints or backfills. Add a safe cutover/rollback plan; do not manufacture historical bills from stock events without user-approved reconciliation rules.

**Gate:** Run end-to-end tests for FC and BR: both show the same Readymades on-hand quantity; a sale at either branch decrements the one shared quantity once and writes only that branch's bill series; same barcode cannot be sold twice across branches; branch-specific non-Readymade quantities remain isolated; wrong-location unit rejection; idempotent retries; multi-line atomic checkout; payment/bill totals; cancellation/refund/return to the originating child; and independent reports. Verify online dispatch still honors reservations and does not double-count or silently consume the offline shared pool.

**Confirmed:** Master Offline parent; FC and BR have independent non-Readymade stock management and separate bill-number series; Readymades catalogue and on-hand quantity are shared between FC and BR.

**Remaining cutover work:** reconcile the 37 product/size overages and 42 unmapped FC units; verify historical FC bill numbering does not collide with `FC-R-000001`/`BR-R-000001`; then deploy the app and verify branch authorization, bill creation, reservation guards, and label capacity using isolated/read-only checks. Barcode sales require the unit's recorded location to equal the selected branch; move it first if needed. Keep online reservations protected; never deduct the same stock in both online and offline ledgers.

### 2. Consolidate Server Access Primitives

1. Introduce one server-only Supabase admin-client factory and shared session/role guards for API routes.
2. Migrate routes in small groups, preserving each route's current auth behavior, status codes, cache policy, error mapping, and timeout.
3. Add route-level tests for admin, staff, franchise, anonymous, and invalid configuration cases wherever those roles apply.

**Keep separate:** Authorization decisions and domain transactions remain explicit. A shared helper must not turn distinct role policies into one broad permission.

**Measure:** repeated client/config/auth boilerplate removed; identical API behavior; no extra service-role client instances per request.

### 3. Reduce Startup Reads And Reload Coupling

1. Map each dataset in `loadAllData` to the tabs and derived calculations that actually require it.
2. Move large or infrequently used data, starting with historical orders and Production Line, to bounded, paginated, on-demand reads. Preserve current ordering, search/filter results, counts, and refresh-after-mutation behavior.
3. Keep small shared catalogs cached in app state only where several screens genuinely reuse them. Do not keep parallel copies of the same dataset in page and component state.
4. Add request cancellation/stale-response protection and visible-tab refresh rules where appropriate.

**Gate:** Compare startup requests/bytes and each affected workflow before and after. Search, order linking, stock commitments, Finance, and Tailor Floor must remain complete; limits must not silently hide older required records.

### 4. Unify Tailor Workflow Implementations

1. Inventory current and legacy Tailor pages, API callers, permissions, and writes. Produce a route-to-screen matrix before changing endpoints.
2. Migrate one legacy screen at a time to the consolidated API/domain path and shared task/approval components.
3. Preserve role-specific admin/staff experiences and source-specific Shopify, Amazon, Myntra, Cut/Stitch, QC, and dispatch rules.
4. Only after caller search and behavior tests prove a route unused, mark it deprecated; remove it in a later change, not during its replacement.

**Gate:** Existing workflow suite plus endpoint authorization, approval, duplicate-import, cancellation, stock reservation, QC, dispatch retry, and mobile UI tests pass. Stock/event/reservation checksums are unchanged except for an explicitly intended real test operation in a disposable database.

### 5. Split Large Screens By Feature, Not By Arbitrary Line Count

1. Extract one cohesive feature at a time from Orders and Inventory first, following existing component boundaries and state ownership.
2. Keep data ownership in one place; extract presentational sections and feature hooks without adding a generic framework or prop-drilling layer.
3. Consider Tailor Dashboard and Finance only after their workflows are mapped and the earlier data/API boundaries stabilize.

**Gate:** No user-visible redesign in this phase. Component-level/browser checks cover loading, empty, error, permission, desktop, and mobile states. Each extraction is behavior-equivalent and independently revertible.

### 6. Reduce Client Bundle And Dependencies

1. Measure production chunks and identify expensive modules that are used only in specific flows (for example scanning, PDF/OCR, or barcode generation).
2. Lazy-load a library only at the feature boundary where it is needed; verify offline/LAN behavior and that the normal inventory/order screens do not regress.
3. Remove a dependency only after repository-wide usage and production build checks prove it is unused. Do not combine dependency upgrades with structural simplification.

**Gate:** Compare route chunk sizes and first-load JS before/after. Verify scanner, OCR, PDF, barcode, and service-worker flows that depend on lazy modules.

### 7. Release In Small Batches

- Deploy each independently tested batch; do not bundle unrelated dirty-tree changes into a simplification release unless their owner explicitly requests it.
- After each release, verify the custom production domain, authenticated role-specific screens, API protections, Supabase health, and one read-only stock/reservation check.
- Keep the previous deployment available for rollback. Database changes require their own compatibility and checksum review before activation.

## Suggested First Implementation Slice

The baseline, local checkout/label implementation, and additive schema migrations are complete. The photo-free Master Offline order cache is applied, but app code remains local because the user asked to test before deployment. The immediate empty-catalog cause is fixed; the FC query confirms 82 rows, 81 with stock. Keep the 42 unmapped historical FC units blocked until reconciled. Do not deploy until the user finishes local testing.

## Universal Barcode Rebuild: Local Prototype (2026-10-12)

- One `ScanCapture` camera/hardware/manual engine now serves Orders, FC/BR and the replacement `/scan` page. Decoding is serialized; inspection no longer triggers stock reconciliation.
- Exact typed lookup replaces fuzzy SKU/name/JSON-substring matching. Existing physical IDs remain valid; ambiguous and unregistered codes are rejected.
- One physical ID helper and one QR + CODE128 label renderer are shared by the inventory surfaces. Inventory's separate SKU print generator and the specialized scanner-page stock writers were removed.
- New local migrations `20261012030000_universal_barcode_registration.sql` and `20261012040000_universal_inventory_operations.sql` provide locked atomic label registration, idempotent send/receive, new-stock receipt, bill-linked return quarantine, inspection and reasoned corrections. **Neither migration is installed in production.** The branch checkout function also has a local canonical-ID update that requires a reviewed versioned migration before release.
- **107/107 disposable-database/API tests pass.** Mocked browser checks cover wrong-location rejection, two-unit batch receipt, mobile layout without horizontal overflow, and actual FC/BR checkout handoff with intercepted sale requests. Real phone cameras, printed labels and physical scanners are not certified yet. Full-project TypeScript still has existing diagnostics; new core modules and the touched new handoff/guard code have no reported compiler errors after repairs.
- Local integration now includes transactional franchise/FBA balances and receipt, partial-roll child identities, multi-size FBA intake, FC/BR/franchise checkout handoff, atomic franchise billing with canonical prices and preserved low-stock requests, and ledger-based receipt history. The original branch billing RPC also has local canonical-ID changes that still require a reviewed versioned production upgrade.
- Deleted retired `events`, `transfers`, `backfill`, `reconcile-movements` routes and the separate aggregate-sync helper. No active callers remain. SKU-only barcode renderers and the franchise-specific photo decoder were removed; shared physical rendering and capture own those implementations.
- Inventory inline stock edits, Inventory/franchise-hub transfers, FBA intake, franchise retail deductions and opening-stock creation now use shared transactional operations. Catalogue metadata forms cannot silently overwrite stock quantities. Existing order ingestion/Tailor stock writers remain their separate reservation-aware business workflows, not generic barcode mutation fallbacks.
- This is **not a live cutover or device certification**. Remaining gates are production schema/column verification, historical unlinked and over-capacity stock reconciliation, printed-label/device tests, coordinated batch barcode conversion, and deployment approval. Related-product discovery beyond exact product/size/location availability is not implemented.
- Historical unlinked/over-capacity barcode records must be reconciled explicitly. The new stock panel flags inconsistent coverage and distinguishes shared stock totals from tracked location counts; it must not invent locations for unlabeled stock.
- Stock entry forms check schema readiness before starting writes while these migrations are staged. Do not deploy, apply production schema changes, or announce "no leftovers" until remaining integrations and the caller audit are complete.

### Barcode Replacement Decision (2026-10-13)

- User prefers replacing legacy software barcodes in bulk rather than maintaining legacy scan aliases. Do not ask them to edit individual records or prepare individual label files.
- Local migration `20261013000000_standardize_existing_barcodes.sql` converts each legacy physical code to `POSH-U-<immutable unit UUID>`, keeps valid modern codes unchanged, and records an old-to-new audit map. It does not change catalogue SKUs, stock balances, product links, location, status, reservations, historical bills or movement events.
- Conversion defaults to preview. Administrator-only `/api/barcode/standardize` requires explicit apply confirmation plus the preview fingerprint; collision or stale-preview errors abort the whole transaction. Operation retries resolve current codes by unit ID without rewriting their original audit snapshots.
- The same endpoint exports paginated conversion history and replacement labels for active stock in one batch. This avoids one-by-one software updates, but software cannot physically attach replacement labels. Old printed physical codes cease to identify the converted units; SKU labels may still identify a catalogue product, never a specific piece.
- Production conversion applied and history-tracked 2026-10-13 after the user approved replacing existing software codes: read-only preview found 326 legacy units, 301 active labels due and 0 deterministic ID collisions. The guarded RPC converted 326 units; read-back verification found 326 standardized IDs, 0 legacy IDs, 326 matching audit mappings, 0 mismatches and 301 active labels due. Stock values, bills, reservations and event rows are unchanged by the conversion function. One admin page at `/barcode-replacements` loads the whole active replacement-label batch; labels have **not** yet been printed or physically attached. The app remains undeployed, so production UI still needs the coordinated release before it understands the new workflows.

## Success Criteria

- Existing task, stock, order, franchise, Finance, barcode, and Tailor workflows continue to pass their behavior/security checks.
- FC and BR see one Readymades on-hand quantity and produce correctly numbered independent bills; shared stock is decremented exactly once, non-Readymade stock remains separate, and returns/reports preserve the selling store. Online Readymade order dispatch remains reservation-safe and never double-counts the shared pool.
- No unreviewed stock, reservation, task-history, or audit changes.
- Fewer duplicate server client/auth implementations and fewer routes with overlapping domain behavior, with caller evidence before removal.
- Fewer initial-page reads and bytes, with bounded/on-demand history where semantics allow.
- Smaller first-load JavaScript for common workflows, measured against a recorded baseline.
- Each implementation batch has a narrow diff, an executable validation gate, and a clear rollback path.
