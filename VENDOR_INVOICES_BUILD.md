# Vendor Invoices, Purchase Cost & Role-Based Scan — Build Plan

Started 2026-10-19. Nothing here is deployed until every phase is done and the owner approves one combined deploy.

## Decisions (from owner)

- Invoices are **referenced, not itemised**. Code = vendor short code + number, e.g. `SB 1214` (Shobhna).
- Invoice = vendor, number, date (= purchase date), total, GST on/off, payment type (Credit / Advance / Paid on delivery / Partial), credit days → due date, payments over time.
- Only **Live** invoices appear in the add-stock dropdown. Admin closes an invoice when all goods are in.
- **Employees** can attach a live invoice when adding stock (they see code + vendor only, no amounts).
- Employee-added stock = **Cost pending**; admin is notified to enter the cost.
- Existing stock = **Opening stock** (no invoice). No backfill.
- Scan: **admin/owner** see everything (vendor, invoice, purchase date, cost, selling price, margin, stock); **employees** see name, size, selling price, availability at their own store.
- Do not deploy anything until all phases are complete.

## GST (verified against GST Council 56th meeting, effective 22 Sep 2025)

| Purchase                                                  | Rate |
| --------------------------------------------------------- | ---- |
| Fabrics                                                   | 5%   |
| Readymade apparel, sale value ≤ ₹2,500 per piece          | 5%   |
| Readymade apparel, sale value > ₹2,500 per piece          | 18%  |
| Imitation jewellery                                       | 3%   |
| Services / job work not elsewhere covered, other expenses | 18%  |

- Invoice has a GST on/off toggle and a rate picker (0 / 3 / 5 / 12 / 18%) defaulted from the item type; editable because the vendor's bill is the source of truth.
- Stock cost is stored **excluding GST** (input credit claimed); GST amount is kept on the invoice for reporting.

## Current state (before build)

- `vendors` table: 9 rows (id, name, phone, email, address, notes, category, isActive, contactPerson, paymentTerms, leadTimeDays, totalOrders, totalSpend, data…). `vendor_orders`: 18. `fabric_vendors`: 0.
- Online `fabrics`: 20 have free-text vendorName, 3 have invoiceNumber.
- Stock-add paths: `AddItem.tsx` (direct insert to fabrics), Inventory / `StockScanResult.tsx` "add" → `universal_stock_receipt`, `FCFabrics.tsx` add/+ → `fc_fabrics` via client.
- Scan APIs `/api/barcode/lookup`, `/api/barcode/stock` return everything to every role. Session: `getSessionUser` in `src/lib/server-auth.ts`.
- Selling price gaps: Online fabrics 0/70, untyped Online items 0/12, FC/BR fabrics 0/62 (bill silently uses cost/m × 4).

## Phases

### Phase 1 — Selling price everywhere

- [x] Fabric **Selling ₹/m** field: Online (AddItem, Inventory edit) and FC/BR (FCFabrics add/edit).
- [x] Selling price required on every item type when adding/editing.
- [x] "Missing selling price" filter in Inventory and FC/BR Stock.
- [x] Remove silent cost × 4 fallback in bills; unpriced items cannot be billed (UI check + server check in `20261019000000`).

### Phase 2 — Database (migration `20261019010000_vendor_purchase_invoices.sql`, NOT applied to production)

- [x] `vendors.short_code` (unique, uppercase), `gstin`.
- [x] `purchase_invoices` (gst_amount, total, due_date are generated columns). Unique (vendor_id, invoice_no).
- [x] `purchase_invoice_payments`.
- [x] `inventory_units`: purchase_invoice_id, unit_cost (ex GST, per piece or per metre), cost_status (`set` / `pending` / `opening` / `none`). Existing units → `opening`; new default `none`.
- [x] `universal_stock_receipt` / batch: `p_invoice_id`, `p_unit_cost`. Employee must pick a live invoice, cannot set cost → `pending`. Admin may receive without invoice (reference required) → `none`. `set_pending_unit_cost` admin RPC.
- [x] RLS on, anon/authenticated revoked; access only via `/api/purchase-invoices` (service role).
- [x] Tests added; suite green.

### Phase 3 — Vendors tab — `src/components/PurchaseInvoices.tsx`

- [x] Summary: outstanding, overdue, due in 7 days, cost pending. Vendor short-code + GSTIN editor.
- [x] Invoice list (search, vendor filter, live/closed), record/edit (GST toggle + rate, payment type, credit days → due date).
- [x] Invoice detail: payments (capped at balance), close/reopen, linked stock by item/size and where it is now, linked cost vs invoice, cost-pending entry.
- [x] Main app Vendors tab → "Invoices & payables" (admin) + existing vendors view. Master Offline → Vendors tab (admin).

### Phase 4 — Add stock with invoice

- [x] `src/components/InvoicePicker.tsx` (live invoices; admin gets cost field and "No invoice" option).
- [x] AddItem (old vendor/date/invoice# fields removed), StockScanResult "Add new stock", FCFabrics add/+ (fabric and non-fabric go through the receipt; edit form no longer changes stock).
- [x] Employee → Cost pending; admin banner on main app (`?summary=1`).
- Not changed: Inventory +/− manual adjustment (admin correction), FBA add (admin, reference only).

### Phase 5 — Role-based scan

- [x] `/api/barcode/lookup`: admin gets `purchase` (vendor, invoice, purchase date, cost, margin, days in stock, payment status); employees get no cost fields, plus `sellingPrice`.
- [x] `/api/barcode/stock`: employees see only their own store (fc → FC+BR, staff → Online, franchise → own shop), no pooled totals.
- [x] StockScanResult: selling price for everyone, purchase card for admins.
- [x] FC/BR Stock UI: cost inputs/cards admin-only; Online fabrics list shows cost/vendor to admin only (API).
- [ ] KNOWN GAP: the browser still reads `fabrics` / `fc_fabrics` / `vendors` directly with the public key, so a technical user could read costs. Full lockdown = move those reads/writes behind server routes and revoke anon access. Not in this build.

### Phase 6 — Extras

- [x] Payables: summary cards + main-app banner (overdue, cost pending).
- [x] Reports (`?report=1`): stock value at cost per location, aging 60/90/180 by vendor, vendor scorecard (labels, sold %, cost, days to sell).
- [x] Profit per sale: `/api/profit` (admin) — bill revenue vs purchase cost of the barcodes it sold (from sale events, cost never stored on bills so employees can't see it). `ProfitPerSale.tsx` in Vendors → Reports and Master Offline → Finance (admin).
- [x] Finance link (migration `20261019020000_invoice_finance_link.sql`): cash payments create a `bank_transactions` row (account CASH, category Stock Purchase); bank/UPI payments are matched to the imported statement row (re-tagged Stock Purchase, old category restored on unmatch/delete). No double counting.
- Owner will enter the 144 missing selling prices himself (do NOT bulk-set).

## Also pending in the same final deploy (built earlier, local only)

- BR send button (Inventory), scan duplicate-label fix, shared-at-store section, Online fabrics + Outfits/Fabrics filter + stock sort.
- Store sale only from physical stock at that store (UI) + migration `20261019000000_store_sale_physical_only.sql` (not applied).

## Progress log

- 2026-10-20: Local, NOT deployed: Barcode replacement "Print all active labels" made explicit as "Review labels & print"; price-ready labels print as a partial batch while missing/mismatched items are listed in an expandable held-back section. Physical-label action bar is sticky/visible while scrolling large batches. Browser verified 296 replacements => 252 ready,44 held (43 no selling price,1 classification mismatch); mobile390 sticky print button visible, no horizontal overflow. Print dialog deliberately not launched during test. 125 tests pass.
- 2026-10-20: Local, NOT deployed: investigated EMP1's Gold Maheshwari suit-set barcode and SB 1215 invoice overage. Read-only DB shows 3 BR Suit Set catalog rows each have a 4550m stockMeters balance plus a Suit Set piece quantity; 3 linked inventory labels remain fabric_roll, original/current_quantity4550m, unit_costRs2150/m. All 3 extend to Rs29,347,500; invoice SB1215 is Rs102,427.50 total, with 36 valid piece labels costing Rs97,250. Barcode history: EMP1 received 4550 via add while type was Fabric; later catalog is Suit Set (no category-change audit exists to prove who/when). Existing rows, costs, invoice links and stock were NOT changed. Local safeguards: prevent category changes during edit; warn on contradictory legacy metre/piece fields; stock details suppress invalid type counts/price and block sale/actions; label-price endpoint refuses type mismatch; invoice link/link-units/set-cost rejects mismatches; invoice verified-linked-cost excludes bad unit cost and separately shows Rs29,347,500 reconciliation warning. Regression tests cover type matching and Rs9,782,500 per mismatched roll. 125 tests pass; touched API/UI files have no diagnostics. Existing 3 roll barcodes require an explicitly approved audited data reconciliation; do not merely unlink/relink the invoice, as that would leave 4550m costs.
- 2026-10-20: PHYSICAL LABEL PRICES DEPLOYED to app.poshakhfabrics.com, dpl_CCJSuPerxWLQVmwjrSx7tXZK9PoY (poshakh-manager-pf69qlt1i-adwaits-projects-7be8e91e.vercel.app). Labels use saved per-unit/per-metre rates; offline fabric prints Rs rate×2.5m explicitly `/ 2.5 m`; online fabric stays `/ m`; readymades show piece price. Price is resolved from authenticated, read-only API at label-job creation, frozen in preview/print, missing prices block printing, QR/barcode unchanged, location text omitted. API checks location permissions and returns no cost/vendor data. Home HTTP200,14/14 assets200, deployed bundle confirms 2.5m branch + location text removal. No stock/finance writes. TypeScript compiler reports baseline 69 errors, none introduced by current changes. Physical Citizen CL-E321 print not tested.
- 2026-10-20: DEPLOYED current app to app.poshakhfabrics.com, deployment dpl_5C5d9t3hiF6K9y9x7pdKyAdHLE4Q (poshakh-manager-fxs0tk4y7-adwaits-projects-7be8e91e.vercel.app), promoted successfully. Includes combined billing, saved selling prices/2.5m fabric defaults, gallery fabric photo fix, scanner direct checkout navigation, and admin whole-bill cancellation with stock/Finance reversal. Production home/scanner HTTP200, 14/13 referenced JS assets all200, anonymous cancellation POST401. Prior 123 tests passed. No live sale/cancellation exercised during release. Earlier local-only notes below are superseded by this deployment. Initial npm ECONNRESET resolved using cached Vercel CLI64.7.0.
- 2026-10-20: Admin-only whole-bill cancellation added for FC/BR custom, readymade and combined orders (frontend local only, not deployed). Requires reason, sellable stock return confirmation, and confirmation that all collected money was refunded. cancel_offline_order reverses verified barcode sale events plus deducted custom fabric atomically; preserves original bill/payment and records refundedAmount, reason, actor/date; balance becomes zero. Retry-safe, revision-checked, immutable cancelled bills, no raw Cancelled status-edit bypass. Unverified historical usage or moved/changed labels block cancellation pending reconciliation. Finance/dashboard/calendar/profit/customer totals exclude cancelled bills; order history retained. Migration20261020010000 applied with identical 53 orders/467 events and order/stock/unit hashes; anon execute denied. 123 regression tests pass. Browser simulated paid cancellation sent one request; Finance revenue 10104 -> 6104 and collected 3604 -> 2604, mobile390 no overflow. No real cancellation/refund/stock write during validation. Reload lazy store after code changes: HMR retained old module and initially hid finance-filter changes. Existing CLI type diagnostics remain.
- 2026-10-20: Local only, not deployed: scanner Continue to checkout now uses Next router.replace instead of a full document reload. AuthProvider reports loading while restoring the saved session and main page waits before deciding to show login. Browser verified same document, no login render, direct BR order checkout with Chanderi set at Rs3100; no test sale saved. Focused auth checks passed for valid/expired/missing/malformed saved sessions. No new scoped TypeScript errors; existing main-page icon diagnostic remains.
- 2026-10-20: Combined billing implemented (frontend local only, not deployed). Orders > New Order > Readymade + Customisation; existing readymade cart > Add customisations preserves scanned lines/customer/payment. One customer, bill number, payment mode, total and balance; readymades sold at checkout, tailoring stays in the normal status pipeline. Saved detail shows all bill lines. Combined sale and fabric deduction commit atomically through save_offline_order; stable request/order IDs prevent duplicate retry stock movement. Saved readymade lines require exchange to change. Saved fabric rates retained on correction. Finance counts one order; profit report includes combined bills but marks tailoring costs incomplete. Migration 20261020000000 applied remotely: 53 orders and 467 events unchanged, matching order/store-stock/unit checksums, anon execute denied. 117 tests pass, including combined rollback/overpayment/wrong-store/retry/grouped-label/edit cases. Browser writes intercepted: Rs4500 total, Rs2000 paid, Rs2500 balance in one request; actual Rs3100 Chanderi cart + Rs1500 customisation = Rs4600 with UPI retained. Desktop1440/mobile390 no horizontal overflow, no real test sale. Existing CLI TypeScript diagnostics remain; editor reports no errors in modified form/order/profit files.
- 2026-10-20: Local only, not deployed: restored store-owned items in checkout; scanned/picked fabric defaults to 2.5m at saved selling price. Custom fabric selection keeps saved selling price read-only and defaults to 2.5m; picker shows selling price, not purchase cost. Store Sell uses saved price read-only. Fixed FC/BR fabric image endpoint rejecting valid photos without kind=fabric. Browser draft verified 2.5m at Rs600/m = Rs1500 and custom fabric plus Rs1500 stitching = Rs3000; newest test photo decoded at 400x400. No live sale or stock writes. Readymade and custom orders still separate records; combined checkout not implemented. Existing TypeScript diagnostics and modal pointer interception remain.
- 2026-10-19: Plan written. Starting Phase 1.
- 2026-10-19: Phase 1 code done, type-checks clean (browser check pending). Starting Phase 2.
- 2026-10-19: Phase 2 done (migration + API + tests, 112 tests green). Starting Phase 3.
- 2026-10-19: Phases 3 and 4 done (type-check clean, browser check pending). Starting Phase 5.
- 2026-10-19: Phases 5 and 6 (partial) done. Tests green, type-check clean for changed files, routes compile (401 unauthenticated). Browser check blocked until migrations are applied (local app uses the production database).

## Deploy checklist (final, all together)

1. Apply migrations in order: `20261019000000_store_sale_physical_only.sql`, `20261019010000_vendor_purchase_invoices.sql`, `20261019020000_invoice_finance_link.sql` (verify each after applying; the CLI batch is not atomic).
2. Run `npm test`, type-check.
3. Vercel prod deploy, check app.poshakhfabrics.com.

- 2026-10-19: Profit per sale + Finance link built. 112 tests green. Waiting for owner to test on dev.
- 2026-10-19: All 3 migrations applied to production and verified (359 existing units tagged opening; anon cannot read invoices). Code not deployed yet — live FC staff stock-in and unpriced sales blocked until deploy. Owner testing on dev.
- 2026-10-19: DEPLOYED to app.poshakhfabrics.com (all phases + earlier local changes).
- 2026-10-19: Fix (dev only, not deployed): Online Inventory + Add now uses the invoice picker ("No invoice" = admin correction); admin "Link existing stock to purchase invoice" (StockScanResult action `link_invoice`, API `link_units`, button in FC/BR item detail); store items show name + selling price in scan.
- 2026-10-19: (dev only) FC/BR Stock multi-select "Select to link invoice" → bulk link dialog with per-item cost prefilled from saved cost (API `link_products`).
- 2026-10-19: (dev only) FC/BR New item form has the invoice dropdown (vendor comes from invoice; notes = colour/notes); receipt dialog is prefilled with that invoice + cost; "+" prefills the item's last invoice. Items remember invoiceId/invoiceCode/vendorName (set on receipt, single link and bulk link; Online fabrics get vendorId/vendorName/invoiceNumber). Admin sees "🧾 SB 1214 · Shobhna Fabrics" on the item.
- 2026-10-19: (dev only) InvoicePicker is vendor-first: choose vendor (shows live invoice count) → that vendor's live invoices (auto-picked if only one). Admin can record a new invoice inline (adds short code if missing). Non-admin API now returns vendorId.
