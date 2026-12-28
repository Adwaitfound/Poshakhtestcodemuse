This is a [Next.js](https://nextjs.org) project bootstrapped with [`create-next-app`](https://nextjs.org/docs/app/api-reference/cli/create-next-app).

## Getting Started

### Manual online fabric stock

In **Inventory**, open a fabric and choose **Add Length** or **Deduct Length**.
Enter metres (up to three decimal places). Admin/owner manual corrections need
no invoice or barcode scan and cannot remove more than the saved physical stock.
Available online labels are reconciled on removal; reserved, in-transit and
branch labels are left unchanged. To receive a purchase with labels, expand
**Link purchase invoice (optional)** instead.

Apply `supabase/migrations/20261217000000_online_fabric_manual_stock.sql`
before using this correction flow. Validate with
`node scripts/test-tailor-workflow.mjs --online-stock-only` using PostgreSQL
tools on `PATH`.

### Customer App tailoring and product intake

The customer storefront shares the offline service price configuration and
garment/measurement presets. Defaults and normalization live in
`src/lib/offline-service-prices.ts`; the customer repo's
`scripts/sync-tailoring-presets.mjs` exports public preset data after worksheet
changes. Normal price/add-on edits are fetched live without a rebuild.

`20261207000000_customer_app_bills.sql` adds the service-role-only app intake
ledger and atomic paid-order publication. Incoming app purchases appear in FC
as linked **Product** and **Tailoring** bills, with blue **Customer App** badges,
the app reference and Shopify order number. Goods/delivery receipts and the
20% tailoring deposit are split, not duplicated. Online stock is not deducted
again from physical store stock. The verified customer phone reuses an existing
customer ID without replacing saved measurements or merging customers.

Custom quote requests are Shopify drafts and zero-value offline requests with
a separate estimate, complete instructions and reference photos. They cannot
start production. Imported pricing, receipts and refunds cannot be changed
through store checkout or customer-wide payment allocation; reconcile them
through Shopify/Razorpay. This is intake integration, not automatic subsequent
balance/refund/fulfillment synchronization. Offline availability is unchanged.

Validate using an installed PostgreSQL server's bin directory on `PATH`:
`node scripts/test-tailor-workflow.mjs --customer-app-only`.

### Choose sizes when printing labels

In **Print physical labels**, use **Sizes to print** to select only the outfit
sizes needed. **Clear sizes** and **Select all sizes** help with large batches;
**No size** selects fabric or other unsized labels in mixed batches. The selected
sizes apply to the preview, printer, barcode PDF and A3 price tags, including
**Copies each**. All sizes start selected. Printing fewer sizes does not create,
remove or change stock or barcode identities; missing-price checks still apply.

### Scanned prices, employee discounts and customer names

Physical barcode scans and label prices use the saved catalogue price at the
barcode's current FC/BR store, including transferred stock. **Refresh stock**
also rereads the selling price; an unset local price never uses the source-store
price. Historical invoice purchase costs are unchanged.

Order and batch scanning also recognize stocked product SKUs, not just unique
physical labels. A SKU with multiple available sizes asks you to choose a size
from the stock list; measured fabric asks for metres. Physical scans retain
their exact label identity, selected-store checks and duplicate protection.

Employees/managers can apply a reasoned manual discount after offers, limited
to the lower of **25% of the remaining bill or Rs 2,000**. Owners/admins retain
their existing allowance; staff finance, approvals and offer management stay
restricted. Install with `node scripts/install-employee-manual-discounts.mjs
--install` (omit `--install` for a rollback rehearsal). Validate with
`npm test -- --scan-discounts-only`.

Linked orders, customer history and reprinted bills show the current name of
their stable customer ID. Name refreshes preserve payments, totals, checkout
revisions and unsaved measurements. Stored financial snapshots, phone and
address are unchanged. Unlinked historical bills require explicit customer
linking; names and shared phone numbers are never used to guess identity.
When a phone already belongs to a customer, select the existing profile unless
you have verified that it is a different person. Explicitly confirm to keep
separate profiles sharing that number; no profiles are merged. This requires
the `20261127000000_confirm_shared_customer_phone.sql` migration.

### Marketing contacts and consent

`20261205000000_marketing_consent.sql` adds `marketing_contacts` (one row per
phone/email with WhatsApp, email and ads opt-ins) and an append-only
`marketing_consent_events` log. Both are service-role only. Checkout shows an
unticked consent box for new bills; staff tick it only when the customer says
yes, and consent is recorded after the bill saves. `POST /api/marketing/contacts`
records or withdraws consent (`withdraw: true`). Owners/admins can export with
`GET /api/marketing/contacts?channel=whatsapp|email|ads&format=json|csv`, or
`channel=ads&format=meta` for a SHA-256 hashed Meta customer-list file.
Amazon buyers are rejected by the database function and must never be added;
Amazon data is for fulfilment only. Existing store and website customers were
imported with `consent_source = owner_attested_existing`.

Sayali can select an existing FC customer for a BR bill, and FC staff can
select an existing BR customer for an FC bill. The same customer ID is used;
the bill remains in the staff member's own store. Before a customer is used
at that store, only their shared contact identity is shown, not the other
store's bills or measurement history. For customers with activity in both
stores, measurements without a verifiable store order are not shown to staff.
In tailoring checkout, new garments prefill measurements with known units
from the current bill or a visible saved order. **Use saved customer
measurements** and **Copy measurements** can also reuse those values, including
unconfirmed ones. Review and confirm measurements separately for each garment;
photos are not copied.

The `20261130000000_add_garments_to_progressed_order.sql` migration allows
adding garments to progressed bills while retaining existing tailoring
history, payments and stock safeguards. Newly added garments remain pending.

The **Delivered** order filter includes bills whose tailoring jobs are all
delivered. If a stock line is not marked delivered, the card says so and
keeps the bill's separate overall status; it does not change saved records.

### Stock sales and vendor insights

Owners and admins can open **Vendors → Reports** to review 90-day tracked
offline label sales, stock age, supplier sales, supplier credit and suggested
type/supplier combinations to investigate. Pieces and metres are separate.
Unlabelled and online sales are not included; missing supplier/type links and
unrecorded rack periods are shown so that the numbers are not mistaken for
complete turnover. Stock age is label age, not necessarily purchase age.
Credit is a review list of live non-advance invoices, not a payment instruction.

For individual in-stock labels, an owner or admin can save an optional,
expiring staff price from the oldest-stock list. Staff see it when scanning
that physical label. It does not change checkout prices, discount limits or
approval requirements. This feature requires the
`20261128000000_inventory_price_guidance.sql` migration before release;
without it, scans and billing continue using normal prices.

### Production Line: two-fabric batches

In **Production Line → Plan new batch**, use **Add second fabric** to select a
different stock fabric and enter its planned metres for the whole batch. Both
rates are locked when planning; stock does not change until **Mark Received**.
Enter actual metres for each fabric on each receipt (enter `0` for a fabric
not used in that receipt). If either stock balance is too low, neither is
deducted. Single-fabric batches keep their existing workflow.

Apply `20261120130000_tailor_second_fabric.sql` to the app database before
enabling this in the deployed UI; older databases do not offer the second picker.

### Integrated Ads Command

Open **Ads Command** in the main admin header (`/ads`); there is no second login
or localhost dependency. Every page and server action requires the signed main
admin session and an exact name in the server-only comma-separated
`POSHAKH_ADS_OPERATOR_NAMES` allowlist. An empty allowlist denies all access.

Reporting and Shopify credentials are separate from main-app Finance settings.
Prefix the standalone Ads settings with `POSHAKH_ADS_`, for example
`POSHAKH_ADS_META_ACCESS_TOKEN`, `POSHAKH_ADS_META_ACCOUNT_IDS`,
`POSHAKH_ADS_META_CREATION_ACCESS_TOKEN`, `POSHAKH_ADS_SHOPIFY_STORE_DOMAIN`,
`POSHAKH_ADS_SHOPIFY_CLIENT_ID`, and `POSHAKH_ADS_SHOPIFY_CLIENT_SECRET`.
Never put these server-only values in public environment variables or commits.

Approval/control history lives in the existing **Poshakh_Ads** Supabase project,
not the main inventory database. Its schema migration is deliberately isolated at
`supabase/ads-migrations/20261116010000_ads_approval_ledger.sql`; never apply it to
the main project or blanket-push unrelated migrations. Configure
`POSHAKH_ADS_PROJECT_REF=bmuhozscfoeqtmiojvdb` and `POSHAKH_ADS_DATABASE_URL`
with a restricted runtime login, verified TLS, and the session pooler on port
5432 (not the transaction pooler). Set `POSHAKH_ADS_DATABASE_CA` to Supabase's
official root CA PEM when required; never disable certificate verification.
Grant schema usage, table SELECT/INSERT/UPDATE,
and sequence usage only; runtime does not need schema creation or DELETE.
Public/anonymous Supabase roles cannot access the approval schema.

For cutover, stop local control writes, snapshot and import **all** existing
SQLite ledger rows, retain original row ordering as `ledger_sequence`, reseed
identities and verify exact counts/content before switching controls. Unknown,
pending and returned-ID outcomes must survive unchanged. Never replay requests,
reset unknown results or create ads to test migration. Disable the old writer
before enabling hosted controls to avoid divergent histories.

All mutation gates default off. Prefix each existing `ADS_*` gate with
`POSHAKH_ADS_` and enable only the previously approved scope. Creation remains
PAUSED and activation requires its own separate, fresh approval. Campaign pause
and budget changes also require verified live targets and explicit approval.
Hosted ledger access serializes operations across instances; per-connection
transactions also serialize concurrent async claims. Pending requests commit
before provider calls, so timeouts are not silently retried.

Run `npm run test:ads` using Node 24 and PostgreSQL 14+ binaries on `PATH`.
Database tests create disposable local clusters on ports 55456/55457 and never
contact Meta, Shopify or production Supabase. Pure workflow, signed-auth,
configuration, schema, durability and duplicate-prevention checks are included.
Browser-local draft plans remain device/origin-local; they are not approvals.

### Meta finance reconciliation

The finance Meta report compares attributed Meta Insights with imported
`production_orders` records. Store revenue is `(finalSellingPrice || orderTotal)
- discount`, excluding cancelled records and non-positive, unshipped records.
Orders count qualifying database rows, not verified Meta deliveries or settlements.
The date range and order timestamps use Asia/Kolkata, with inclusive calendar dates
and an exclusive next-day boundary. Every day appears even without Meta activity.
Stored orders are paginated; a failed/incomplete read fails the report instead of
silently showing zero revenue.

Configure `META_AD_ACCOUNT_IDS` with all reporting accounts and
`META_AD_ACCOUNT_NAMES` with comma-separated `act_ID=Name` pairs. The current
INR/Asia-Kolkata accounts are PoshakhAD2 (`act_325761860503286`), Poshakhfabrics
(`act_3802939053359868`) and PoshakhINR (`act_1556543769812764`). Changes to
production environment variables require a new deployment. Never commit tokens.
Only combine accounts with the same currency and reporting timezone.

For each Meta source row, Purchase count and value use the same action family:
website Purchase, otherwise `purchase`, otherwise `omni_purchase`. Overlapping
aliases are never summed; account totals can still overlap in attribution.
Store-minus-Meta revenue is a comparison, not a measure of missed tracking.
Store revenue remains store-wide when an ad account is selected; budget
suggestions and the blended profit strip are disabled for that view.
No Pixel/CAPI events are sent by this reporting endpoint.

Run focused regression tests with
`node --test scripts/tests/meta-finance.test.mjs`.

### Customer-linked product bills and tailoring requests

Master Offline starts new **Product bills** and **Tailoring requests** separately.

**Tailor Floor** in Master Offline is admin-only and uses the selected FC or BR store's tailoring history, including delivered and cancelled orders. Staff still assign jobs and record handovers from Orders. The weekly tally counts dated send and receive events (including rework trips); outstanding quantities show jobs currently marked sent. **Payments & margin** shows tailoring charges after discounts and direct tailor cost, excluding product charges and overheads. Record a payment against each returned outfit/job with its payment reference. This records a payment already made, not a transfer or a customer payment. Older payments are not imported automatically. Each job card also shows the client charge, tailor cost, other costs, profit, margin and a paid/not-paid badge; admins set the outfit's tailor cost, mark the tailor paid and add **Other paid for this order** (description + amount, removable) directly on the card. **Tailor cost per outfit** on the floor sets the usual per-piece cost for each outfit type, and its **Whose cost?** picker sets a tailor's own per-piece cost per outfit type (`offline_tailor_rates`), which wins over the usual cost. Tailor costs are no longer edited in Finance (Finance edits client charges only). Cost order everywhere (Floor, Finance, payouts, payments): cost set on the outfit → cost saved at assignment (the tailor's own cost is copied onto the outfit when it is assigned) → tailor's own cost → usual outfit-type cost. Payment records use `offline_tailor_job_payments` (`store_tailor_payments` migration) and other order costs use `offline_order_expenses` (`order_other_expenses` migration); both were applied on 2026-12-19.

**Tailor copy QR slips.** Every printed tailor copy of a saved order carries a QR code (`PTC1:<orderId>:<jobId>`, see `src/lib/tailor-slip.ts`). When the tailor returns the outfit with its copy, scan it under **Scan returned slips** on the floor (or **Scan returned tailor copies** in Orders → Tailoring queue for staff). An outfit marked sent to tailor is recorded as received; anything else is reported, not changed. Admins also see the scanned batch grouped by tailor and can record one payment per tailor for every unpaid outfit in the batch that has a cost. Scanning never marks older outfits paid on its own.
Use the floor's **Jobs** view to search or filter garments, **Weekly tally** to compare pieces sent and returned, **Payments & margin** for financial totals, and **Tailor cost per outfit** for rates.
In an individual order, **Tailor payment & profit** initially shows Client charged, Tailor charge and Profit. Tap the summary to see outfit amounts, payment status and controls, other recorded costs, and the margin. The Tailor Floor report keeps its full layout.

A customer can have any number of independent requests, each with its own bill,
payment balance and garment jobs. Product stock is deducted once at sale.
Tailoring references material from an existing same-customer product bill or
customer-owned material; it does not sell or deduct the material again.
After saving a product bill, **Add tailoring** carries its customer and purchase
reference into a separate service bill. Historical combined bills remain intact.

Each tailoring job can reference several purchased fabrics. Under **Material**,
tap each fabric photo and label its use (Kurta, Trouser, Lining, Sleeves, or
Trim/add-on), optionally recording the length for that part. A single garment
may use multiple fabrics, and purchased fabric can accompany customer-owned
fabric/photos. These are tailor instructions, not another stock sale or product
charge; enter any additional stitching charge under Charges. References must
resolve to the same customer's noncancelled purchase in the same store.
Historical linked readymade/combined bills receive stable read-only line IDs
when needed; existing receipts are not rewritten.

**Save progress** is available at every step of new Product and Tailoring
checkout. It stores a cloud draft shared with authorized staff at the same store, including jobs, materials,
photos, measurements, dates, discount selections and the current step. Open a
new checkout for the same store/type, choose **Saved drafts**, and **Resume**.
Incomplete drafts require neither confirmed measurements nor payment.
Saving progress never issues a bill, records a payment, reserves/deducts stock,
or creates a customer. The final checkout revalidates stock/prices and marks
the draft completed atomically; it cannot be billed twice. Concurrent draft
edits are revision-checked. Saved-order edit progress remains private to the account that saved it.
Drafts containing private accounting fields can only be shared with accounts
permitted to see those fields.
Save selected customer-profile edits before saving a draft.
**Delete** next to a saved draft removes it permanently (the person who saved
it, a manager or an administrator; billed drafts cannot be deleted). If that
draft was still open somewhere, the open bill can still be completed and its
autosave keeps the work as a new draft.

Signing in is remembered for 30 days and renewed while the app is used. Only a
real sign-out (password changed or account switched off) logs a device out; a
network or database hiccup when reopening the app keeps staff signed in.

New Product checkout has Customer, Products, Review and Payment steps; older
drafts reopen at their corresponding step. Use **Batch scan stock** to scan,
enter barcodes or use the camera; expand **Browse stock** to choose items
manually. Browse stock by swiping the product carousel or using its
previous/next controls. Search or filter to narrow results; **Show more
products** adds the next group without clearing selected stock. Review the
selected items before completing the bill. In new product and tailoring
checkouts, choose a payment mode from the dropdown; bill total, paid now and
balance appear in the bottom bar.
In both checkout flows, tap the circled exclamation marks for step and field
guidance. Draft save and unsaved-change status remain visible.
On phones, product steps fit in one row.
To collect by multiple methods, choose **Split payment** on the final payment
step and enter the amount received by each method. The amounts must add up to
the paid-now amount, including for partial advances. Each method is recorded
separately for payment reporting. Split checkout requires the
`20261125000000_checkout_split_payments.sql` database migration.
For a saved unified order, record a newly received payment in the order's
Payment screen or while applying an order correction; choose **Split payment**
to divide that payment across methods. Earlier receipts are not rewritten.
Saving progress alone does not collect payment. Saved-order split collection
requires `20261201000000_split_saved_order_payments.sql`.
Administrators can correct an incorrectly entered saved-order payment from the
Payment screen, with a reason and confirmation that it is not a refund. The
original entry remains in the audit history and an offsetting correction
reduces paid and increases the balance. Existing refunds and unclassified
receipts require reconciliation first. This requires
`20261202000000_correct_offline_payment_entry.sql`.
In both checkout types, enter a discount code directly on the payment step or
choose an eligible loyalty offer. Authorised users can open **Add manual
discount** for the amount and required reason; manager limits still apply.
The checkout remains scrollable on smaller screens or when more details are present.

Existing text/Firestore customer IDs remain valid for history, profile editing
and separate bills; new customers still receive UUIDs. IDs, not names or phone
similarity, define customer linkage. No historical identities are merged.
The additive `20261104020000_tailoring_materials_and_drafts.sql` migration
preserves existing business rows. Validate these features and customer/tailor
regressions with `node scripts/test-tailor-workflow.mjs --material-drafts-only`.
Apply `supabase/migrations/20261112000000_preserve_tailoring_status_on_correction.sql`
individually after the earlier tailoring migrations to allow corrections that
retain existing job progress. Do not blanket-push unrelated migrations.

**All bills** remains one list. **Tailoring queue** tracks only garment jobs,
with stage, assigned tailor and overdue filters. Each garment follows:
Taken → Assigned → Sent to tailor → Received from tailor → QC → Ready → Delivered.
QC failure records Rework and a repeat handover; receiving does not pass QC.
QC records an explicit pass/fail with photos. Delivery requires its own evidence
and full payment of that tailoring bill.
QC photos are uploaded to private order-media storage before saving. Apply
`supabase/migrations/20261222020000_qc_stored_photo_validation.sql` after the
order-media storage and guard migrations so both tailoring and historical
stitching QC accept registered, same-order photo references rather than inline
images. Validate with `node scripts/test-tailor-workflow.mjs --order-media-only`.
Store-stock catalogue photos are still inline on `fc_fabrics`; checkout uploads
the photos of the billed products first, and
`20261222030000_offline_order_catalogue_photo_refs.sql` swaps the copies the
database places on bill lines for those stored references before the guards run.
Different garments and requests may progress or be delivered independently.
Payments stay independent from production, and each bill shares its own totals.
Customer payment allocation explicitly distributes one received amount between
bills without counting that receipt twice. Finance separates new product and
tailoring revenue while leaving historical/combined revenue in its own bucket.

**Customers** links records only by stable customer ID, never by matching names.
Identical names with different phones are supported. Profile name, phone and
address edits retain that ID and do not rewrite issued receipts. A duplicate
phone requires explicit review; profiles are never automatically merged.
Checkout offers **Edit selected customer** and **Choose / create another customer**
as separate actions. Full order measurements, units and sheet photos are
available under the customer's **Measurements** tab. Confirmed profile revisions
are reusable for new jobs; sent-job snapshots remain unchanged.
In a tailoring job's Design section, **Draw design** opens a full-screen editable
book page for finger, stylus or mouse. The layout follows a drawing-app
pattern: actions, selection and image movement are on the top left; pen,
eraser, **Insert photo**, layers, colours and Save are on the top right. The left
rail holds the brush or eraser size slider, a brush opacity slider (5–100%,
saved with each pen stroke and printed) plus undo and redo. Tap the page to close an open
panel; that tap does not draw. Open **Actions** (wrench) for the page, garment
outline, print and other options. Landscape orientation gives the
landscape page more room. Choose a blank, lined or garment-outline background,
select a pen colour and size, erase parts of strokes with an adjustable eraser,
and use **Insert photo** to place up to four images from the device camera or
gallery, or previously attached fabric or sheet photos. A placed photo keeps its
shape, is selected straight away so it can be dragged, and large photos are
reduced automatically to fit the saved page; the position and size controls in
the photo panel adjust it further. The editor uses a landscape A4 page. Existing square drawings are
centred on it without stretching. Use two fingers to move the page, pinch to
zoom, or twist to rotate it. A quick two-finger tap undoes, and a quick
three-finger tap redoes; moving fingers are treated as navigation instead.
Single-finger drawing stays enabled throughout; drawing that starts off the page
is ignored. The page fills the screen around it, and the round **Recentre**
button at the bottom right restores 100% zoom, straightens it and centres it.
The **Turn page** button beside it turns the page sideways (labelled **Fill
screen** on portrait phones) so a landscape page uses the whole phone screen;
twisting near a right angle snaps to it.
For mouse or accessibility use, optional zoom, fit and one-finger move controls
are available under **Optional zoom and movement controls**. The page initially
fits the screen; **Fit page** restores that view if it is moved away. Zoom and rotation
only change the view and are not saved or printed.
Open **Layers** to add, hide, reorder or rename layers and add text.
Use **Select item** to move an individual stroke, photo or text and adjust its
size or rotation. Hold at the end of a roughly drawn line, rectangle or oval to
refine it. These are basic drawing aids, not full Procreate feature parity.
Under **Actions**, add an optional outline for the job's garment. The
outline consists of editable strokes and can be undone; common sets show a
simplified top and bottom, while unsupported custom garments use a generic
guide. These are drawing guides, not exact garment patterns.
Choose the tailor, customer or Poshakh copy before opening the print/PDF view.
Customer and Poshakh copies use landscape A4 and include the bill total, paid,
pending and garment charges. Tailor copies omit those price fields and offer
landscape A4, portrait A4 and 4 × 6-inch thermal paper. For a tailor copy, use
**Open Tailor PDF** → **Download PDF**, then print the downloaded file. The
PDF keeps the drawing and work details on page 1 and measurements on page 2.
For customer and Poshakh browser printing, use the matching paper size, 100%
scale and disable browser headers and footers in the print dialog.
Saved order receipts also
offer these drawing copies separately from the bill; choose the garment when
there is more than one saved drawing. Check the drawing and
instructions for handwritten prices before sharing. The view warns if other content
does not fit or photos cannot load; linked photos depend on the original
image remaining available. Save the page, then save the draft or order to retain it. Saved pages
can be edited until work starts and viewed afterwards. Drawn measurements are
references only and do not enter or confirm numeric measurements. Existing
image-only drawings remain in design photos and cannot be edited.
Apply `supabase/migrations/20261113000000_editable_measurement_book.sql` after
the preceding tailoring migrations before using this feature. The editor and
order writes fail closed until the database migration is available.
Apply `supabase/migrations/20261204000000_layered_measurement_book.sql` before
using layers, text or image rotation. Older drawings remain editable; advanced
drawings and drafts cannot be saved until the additional setup is ready.
Checkout reloads the selected customer and can recover confirmed numeric values
from their linked noncancelled orders when units were explicitly saved. Staff
must review the values and units again; photo-only or unconfirmed measurements
are not automatically filled.
Unlinked historical bills require verified, audited manual linking.
Repeating a historical request creates a new tailoring bill with fresh job IDs,
no old handovers or stock lines, and mandatory measurement re-confirmation.

In tailoring checkout, use Customer, Garment, Design, Details, Review and Payment
to move through the order. Add and switch garments with the tabs; each garment
keeps its own material, design, measurements, delivery and charges. The Details
step starts with the service's usual measurements and keeps other measurement
groups available. Kurta Salwar Set includes upper arm and front/back neck depths.
In Design, Extra materials uses the same free-text instructions as Write notes
to record what needs sourcing; it does not add a separate charge or cost.
Sheet-photo upload and local photo
reading are not offered in this checkout; previously attached sheets remain
visible and available as drawing references.
In product checkout, drag the arrow to the right to continue or save. Keyboard
users can activate the control with Enter or Space; the **Use button instead**
option provides a single-tap alternative. Tailoring uses a single-tap Next button.
The photo-based purchased material picker is grouped by bill. Search by fabric, colour or bill number; each
garment independently references its selected line. Purchase history loads full
saved photos, preferring the bill snapshot over the current catalogue photo.
Missing or broken photos show "Photo unavailable". The selected photo can be
opened at full size and appears in saved request details. No selection sells
stock or adds the product charge again. Tailoring checkout uses a light green
layout; product checkout retains its existing appearance. Purchased
material choices remain swipeable and keyboard-focusable.
Customer, order-date, payment and discount explanations are behind
circled-exclamation help icons (tap, or focus and press Enter/Space). Required
fields, customer identity, totals, errors and pending-measurement status stay
visible. Historical combined checkout remains compatible with its existing UI.

### Admin revenue, direct profit and tailor costs

**Finance → Profit & costs** is restricted to owner/admin accounts, including API
and private-table access. It separates Product and Tailoring net billed revenue
by store and order business date, allocating discounts proportionally in exact
paise. Collections and bank settlements do not change billed revenue.

**Service charges & tailor costs** lists configured and previously ordered
services. Enter the customer charge and default tailor cost **per garment**;
customer charges prefill future orders, never reprice issued bills. Defaults
apply to existing jobs without an override and are labelled current-rate
estimates. **Order/job costs & profit** allows an audited per-garment override
for each tailoring job; quantity multiplies the cost once. Include additional
tailor add-on charges in the override when needed. Private tailor costs are
never stored in the public price configuration or customer-facing bill.

Product costs use saved line costs when available, otherwise current inventory
costs (including linked online sources). Legacy catalogue zero values may mean
blank costs and are treated as missing; explicitly entered zero tailor costs
are valid. Unknown/deleted inventory costs do not become zero. Revenue remains
visible, but unknown-cost lines are excluded from profit with counts, pieces/
metres, and uncovered revenue. Historical bills whose component amounts cannot
be reconciled are reported separately with their unallocated revenue.

This is direct gross-profit estimation, not confirmed tailor payouts or profit
after shop overheads, tax, or bank fees. Default-rate and current-inventory edits
recalculate estimates; per-job overrides remain fixed until an admin edits them.
The additive `20261104010000_offline_profit_costs.sql` migration creates private
rates, job overrides and audit records without changing existing business rows.
Run focused costing tests and payment-finance regressions with
`node scripts/test-tailor-workflow.mjs --profit-only` using the PostgreSQL server
and locale prerequisites described below.

### Payment modes, cash counts and bank settlements

Master Offline **Finance → Modes & bank** splits actual dated receipts into Cash,
UPI, Card, Bank Transfer and Unclassified, with received/refunded/net amounts.
Collection filters use India receipt dates, not editable order dates. New
collections snapshot their own payment mode, so a later Card balance payment
does not relabel an earlier Cash advance. Refunds without an explicit verified
mode remain Unclassified. Administrators can confirm an unclassified receipt's
mode against payment/refund proof; this is separately audited and does not
rewrite the bill or its receipt history. Undated historical money stays excluded.

Administrators can record verified bank credits with gross settled amount, net
bank credit, fees, date and reference. The server checks the cumulative verified
digital balance and rejects duplicate active references and over-settlement.
Partial settlements are supported. Outstanding is all-time, not apportioned to
the selected collection dates; bank history filters by bank-credit date. These
are manual confirmations, not live bank or gateway integration. Incorrect
settlements can be voided with an audited reason, never deleted. Later verified
refunds can produce a negative outstanding balance that is shown for review.

Existing shift cash counts are available here. Net Cash collections are not an
expected drawer balance: reconcile opening cash, cash expenses and withdrawals
separately. Store access and finance visibility remain unchanged.
Install `20261104000000_offline_payment_finance.sql` after the customer/tailoring
and business-date migrations. Existing business rows and installed migrations
are left unchanged. Validate with
`node scripts/test-tailor-workflow.mjs --payment-finance-only` using the installed
PostgreSQL server binaries on PATH (not the client-only libpq tools).

### Daily WhatsApp reports

In **Finance → WhatsApp report**, pick FC, BR, or both, then choose a report
type. **Overview** has Morning update and Day summary; the other options
generate just the selected list, such as Payments pending or Orders taken today.
**Send to WhatsApp** opens one prefilled message with a link to that list.
**Open full report** shows it in the app. The link is valid for three days and
requires a staff login with access to the selected store.

### Shared inventory product types

Online Readymade, BR and FC share product types, including **Shirt** and
**Men's Kurta**. In Add Item, Online item editing or a new variation group, owners/admins can choose
**+ Add new product type**; saved types become available to all three stores.
Custom types are piece-based products; Fabric remains metre-based.
In Online editing, **Stock kind: Outfit** is the general clothing classification;
the separate **Product type** selector holds the exact shared category.
Owners/admins can also open **Manage product types** there to remove an unused
type or merge it into an explicitly chosen replacement. Used types cannot be
removed without a replacement. A confirmed merge updates current Online, BR and
FC product categories and colour-group versions atomically, retaining quantities,
sizes, prices, photos, physical labels and past bills. It does not merge products
or their stock balances. Fabric, Outfit, Other, Saree and Accessories are core
stock types and cannot be removed. Removed types are not restored by built-in
picker defaults. Apply `20261118020000_remove_product_types.sql` first; the
guarded installer `node scripts/install-product-type-removal.mjs` rehearses with
rollback, while `--install` commits the functions without changing existing data.
Online products keep a separate `productCategory` without changing their
physical inventory type. Transfers preserve this category. Existing transferred
items classified as Other are corrected only when their source product identity
provides the category; quantities, labels and financial history are unchanged.
Install `20261102000000_shared_product_categories.sql` before using these controls.

Readymade transfers use separate Online, BR and FC balances. Sending removes
stock from its source immediately; it remains in transit until the destination
confirms **Receive stock**. Received stock appears in the store's physical
inventory and guided checkout, using the original labels and product category.

Physical price labels resolve the saved selling price from the barcode's current
FC or BR catalogue, including transferred items that retain an original branch
or Online product ID. Editing BR's price does not change FC's labels. Missing or
invalid local prices and ambiguous local identities cannot print a stale source
price. Fixed fabric labels still multiply the local per-metre rate by the actual
cut length. Close and reopen the label preview after saving a price change.

For size-based BR/FC outfits, **Adjust Stock → Size to reduce** selects the
specific size, including numeric sizes and standalone items. Enter a whole-piece
quantity and press **−**; other sizes are unchanged. A single available size is
selected automatically. Reductions use the administrator-only stock operation
to keep physical labels and both size breakdowns synchronized, rejecting
shortages, stale counts, protected labels and ambiguous aliases. **+** still
opens the invoice/barcode receipt flow for additions. Apply
`20261124000000_size_stock_adjustments.sql` first; the guarded installer
`node scripts/install-size-stock-adjustments.mjs` rehearses with rollback and
`--install` commits only the function update with existing inventory unchanged.
Run `npm test -- --size-stock-only` for the focused UI and PostgreSQL checks.

The Online catalogue in Master Offline is read-only, not store stock available
to sell. Apply `20261102010000_location_readymade_stock.sql` before using
location-separated billing.
The installer defaults to preserving the old total and blocks inconsistent
barcode balances. After explicit owner approval, use
`node scripts/install-location-readymade-stock.mjs --verify --barcode-locations-authoritative`
for a rolled-back rehearsal, then replace `--verify` with `--install`.
This makes active barcode locations the minimum stock truth for conflicting
product/size groups, retains unlabelled surplus, and records each approved
quantity increase in `location_readymade_reconciliations`. It does not rewrite
barcodes, transfers, orders, payments or original branch metadata.
Apply `20261102020000_offline_group_identity_cast.sql` to fix product-group saves
on both legacy text IDs and UUID branch IDs without changing existing identities.

### Original Tailor Floor restored

The original built-in **Tailor Floor** is active again, replacing the standalone
replica trial. It reads its preserved `tailor_floor_documents` tasks, Setup and
ledger directly; no Firebase export is needed for these records. Admin and staff
views, production/QC, payments and sign-off use the existing app login. The main
app's bottom menu remains available on desktop; smaller screens use header Menu.
The old production URL opens `/?tab=tailor_floor`.

If the Tailor Floor retirement migration was applied, manually apply
`supabase/migrations/20261031020000_restore_readymade_tailor_floor.sql`
before saving. Do not undo the Franchise or
Production Line retirement migrations or run a blanket database push. The
restoration does not import Firebase data, change stock quantities, release
reservations or restore the removed Stock/Prod Line screens. Existing
visible-only polling and backoff remain in place.
Successful Tailor Floor changes also broadcast a data-free invalidation hint.
Open admin, manager and staff floors coalesce those hints and refetch authorized
Tasks/Live data in the background; reconnecting or returning to the app refreshes
immediately. The one-minute visible-only timer remains a fallback if live sync
is disconnected. Ledger history refreshes only while a ledger/report tab is open.
Ledger approvals preserve the current table, filters and scroll while refreshing,
and pending Setup edits are not replaced by background configuration reads.
Admins can tick pending ledger entries (or **Select all pending**, up to 50) and
use **Approve selected**. Each entry is approved in its own transaction, so a
failed entry (for example a missing QC photo) stays selected with its reason
while the rest are approved. Approvals update the open list in place instead of
reloading the whole ledger.
Tailor Floor style search accepts words in any order (for example, `dual dress`)
and lists each selectable style once. Style and ledger thumbnails try the saved
inventory photo if the preferred image is missing or fails to load.
Pieces not in inventory yet (samples) can use ··· → **Send to Samples**
(migration `20261222060000_tailor_send_to_samples.sql`): QC is approved and the
tailor is paid, but no stock is added. The piece appears in Samples as
"Unnamed sample · tailor · date"; naming it in **Add to Inventory** creates the
outfit with its sizes and keeps the tailor-ledger link. Custom BR/FC orders
logged under an online channel should be fixed with Edit entry → BR/FC, then
approved as store work.
The restoration also stops Tailor saves from mirroring into the retired
`production_line` and `production_batches` archives. New Tailor batches remain
in Tailor Floor's own ledger/batches; reports reading the retired
`production_batches` table will not include these new entries.

Offline saved-order and checkout bill previews provide **Print / Save PDF**,
**Download PDF** and **Save as image (PNG)**. Printing opens a visible view
directly from the click; tap its Print button to invoke the browser print dialog.
Mobile browsers and installed PWAs that do not offer printing can download the
PDF and use their PDF app to print or share. Barcode labels have a separate
**Download barcode PDF** preserving the selected sheet dimensions and copies;
print it at Actual size / 100%, not Fit to page. PNG downloads capture the entire receipt
without the preview controls. Both include saved item lines, discounts,
payments, store identity and the website QR. Output errors are shown in the
preview; exporting never creates another order or changes stock.
Bill previews also provide **Send to WhatsApp**, which opens a customer chat
with a thank-you message, bill number, total, paid and pending (total minus paid).
Only missing numbers fall back to 8484820051; invalid numbers require correction.
This chat action does not attach files. For an attachment, JPEG is the default;
PDF remains available under **Attachment**. Tap **Prepare bill
to share**, then **Share bill JPEG** (or PDF) and select WhatsApp and the customer in the
phone's share sheet. The second tap preserves the browser's sharing permission.
File sharing requires a supported secure browser; otherwise download and attach
the JPEG or PDF manually. **Download JPEG** saves the whole receipt as an image;
PNG downloads remain available too. WhatsApp may handle the text separately from the attachment;
the app cannot preselect a share-sheet recipient or verify message delivery.

Local `npm run dev` uses `.next-dev`, while production build/start use `.next`.
Keeping the outputs separate prevents production builds from replacing chunks
in a running development server (which otherwise causes missing-module errors
and failed inventory requests). Restart development once when adopting this
configuration; do not clear a live server's build output.

### Tailor Floor production costing and receipts

Offline **Bills & stitching** records an explicit per-job **Sent to tailor**
handover in order details. Staff confirm measurements, save any reference edits,
then mark the job sent only after physical handover. The record stores the staff
member and time, supports safe retries, and does not move stock or payment.
The order card shows sent/received/trial/delivered counts; the Sent to tailor
filter includes partially sent orders still awaiting the tailor. Historical
jobs are not backfilled with invented handover records. Existing QC and payment
requirements remain unchanged.

Checkout and saved-order details use mobile-height panels with separately
scrolling content and safe-area bottom actions, so the footer cannot cover
inputs. Checkout shows one step at a time, starts product browsing at twelve
cards with Show more/search, and opens the newly added stitching job while
retaining other drafts. Mobile inputs use 16px text to avoid iOS focus zoom. Install
`20261101000000_offline_tailor_dispatch.sql` before deploying the new order API.
Run `node scripts/test-tailor-workflow.mjs --unified-only` for the isolated
checkout, dispatch and mobile-state regression suite.

New stitching jobs use five numbered setup cards: Garment, Material, Delivery &
charges, Design, and Measurements. One card is expanded at a time; collapsed
cards retain their values and show a summary. Design references are optional,
and measurements may remain pending until cutting. The setup navigation does
not save the order: staff still confirm it in Payment. Duplicate/remove actions
are under More job actions.
The rest of checkout uses the same visual grouping: Customer details, Scan stock,
Browse stock, selected item cards, Review your order, optional Discounts & loyalty,
and Payment. Review shows individual item/job cards with separate stock/service
totals; payment totals remain visible without mixing them into the input fields.
Stitching material choices are stacked full-width cards, with icons on the left
and add actions on the right, so their labels fit comfortably on phones.
Orders shows historical readymade sales, stitching orders and unified bills
together with one customer/item/phone search and shared status filters. New bills
use the guided checkout only; the Previous order forms entry and separate
readymade tab are removed. Historical bill printing, editing and cancellation
remain available when opening those bills from the combined list.
FC staff and Sayali at BR can select an existing customer from the other store
for a new bill. The customer identity is shared; order and measurement history
remains limited to the staff member's store.
Historical stitching details use Order, Tailoring and Payment tabs. Their
correction form uses Customer, Tailoring and Payment sections; historical
readymade corrections use Customer, Products and Payment sections. These
sections retain the original fields and do not convert the underlying bills.
An unstaged garment on a non-unified order already marked Delivered is shown
as Delivered; explicitly recorded garment stages remain unchanged.

Customer details include an optional address, prefilled when selecting a saved
customer and editable on order corrections. It is saved with the customer and
bill and appears on printed/shared receipts. Apply
`20261101030000_offline_customer_addresses.sql` before using this field.

New bills include an **Order date** card. Owners/admins can also correct the
business date of saved unified, stitching and historical readymade bills.
Daily/monthly bill revenue uses this date in Asia/Kolkata; the original creation
timestamp remains unchanged. Collected payments and confirmed refunds are
reported on their actual audited receipt dates, independently of the order
date. Historical amounts with no verifiable receipt date are excluded from
period collection totals with a visible warning rather than assigned to an
invented date. Apply `20261101020000_offline_order_business_dates.sql` before
using these date controls; it preserves stock, totals and creation timestamps.

Owners/admins can open a saved unified bill and choose **Edit all order details** to correct
customer/contact information, bill notes, sold quantities/sizes/unit prices,
stitching jobs/materials, delivery dates, charges, measurements and reference
photos using the same guided checkout cards. Active and completed bills allow
corrections; cancelled bills remain locked. A correction reason is required.
**Save order** remains visible on every edit step and saves unfinished progress
to the existing server-backed drafts store, even with incomplete garment details,
blank delivery dates or no correction reason. It does not update the original
bill, move stock, record payments or finalise stitching. After a reload or reopening
the app with the same account, edit the original order and choose **Saved progress**
then **Resume**. Saved progress is scoped to the account, store and original order;
new-bill drafts are separate. Failed saves show an error and retain the same retry
identity. Only a confirmed progress save allows closing without an unsaved warning.
**Apply order changes** on the final review step commits the correction, with the
required reason and fresh refund/stock-return decisions. Restoring a draft retains
its original order revision; if someone has since changed the bill, its progress
can still be viewed/saved but must be reconciled before applying. Draft saving
requires the existing checkout-drafts migration, not an additional migration.
Finishing a garment card only updates the current form until progress is saved or
the correction is applied. The edit footer separates
products, stitching/design, discount and already-paid amounts. Adding stitching
does not recharge the sold material or collect an additional payment.
Unsaved references/measurements in saved-order details also have a persistent
**Save changes** button across tabs; payment and fulfillment remain separate.
Reference-photo **Camera** opens a live rear-camera preview with **Capture** and
**Close** controls; **Gallery** opens the photo picker. Camera access requires a
supported browser, HTTPS and permission; blocked/unsupported access shows an error
instead of silently opening Gallery. The upper-body worksheet includes **Sleeve
Round** immediately after **Sleeve Length**, including when editing saved jobs.
Existing job identities keep their handover, fulfillment and QC history; newly
added jobs start pending. Store identity and audited workflow history are not
rewritten by the correction form.

Unchanged stock is not sold again. Added quantities consume available stock;
removed quantities are restocked only when staff explicitly confirm that the
specific items/material were physically returned unused and saleable. Unchecked
reductions do not restock cut/used material. Payments already received are not
freely overwritten: collect additional payments in order details, and confirm
the actual refund if a corrected total is below the recorded payment. The
original discount amount is retained by default; turn off **Keep the original
discount** to remove it or select a newly validated discount. Confirmations reset
when the relevant quantities or total change. Corrections use revision checks,
safe retries and an audit, and update the saved bill rather than creating a
second order.
Install `20261101010000_unified_offline_order_editing.sql` before enabling
saved-order corrections; the API reports setup pending rather than applying
an unsafe legacy edit when this migration is missing.

**Production** inside Tailor Floor adds costed batches without reopening the
retired Prod Line screen. Plan an outfit and sizes, recipe/default fabric or
reviewed override, planned metres, cutting/stitching piece rates and batch
accessories, packaging and other costs. **Tasks and Production are independent.**
For manually assigned Tasks, set **Tailor rate per piece** when adding the task,
or use its **Edit** action while it is queued, before starting Live. This is
tailor pay, not the product selling price. Changing the work type resets the
default rate (250 for Both, 120 for Cut/Stitch); then enter the agreed rate.
Started task rates remain source-managed. Administrators can correct pending
ledger details and rates with an audit; approved v2 entries permit audited
tailor-rate corrections but keep stock details locked. Delete voids pending or
rejected production ledger entries without returning work to Live or changing
stock. Voided entries disappear from active reports but retain their audit.
Apply `supabase/migrations/20261031080000_tailor_ledger_corrections.sql` for
these correction and void actions. Live submission creates separate
ledger entries for different rates, including a valid zero rate.
Production never converts tasks or creates follow-on tasks/batches. The outfit's
fabric recipe can prefill planned metres; missing rates and recipes need review.
Opening the form, creating a batch and starting it do not move stock.
The outfit and fabric selectors show searchable image thumbnails and selected
image previews. Click a selected preview to enlarge it. Missing images have an
explicit placeholder; product identity remains the inventory ID, not its label.
Task and ledger style pickers retain product names and save inventory IDs in
the separate productId field; only Production pickers use ID-valued selection.
Apply `supabase/migrations/20261031070000_repair_tailor_task_product_names.sql`
to repair queued manual tasks whose product name was accidentally saved as an
exact inventory ID. Started work, linked tasks, ledger history and stock are
not changed.
Production Received has no QC photo uploads; QC photos remain in Tasks.
Previously saved Production proofs remain viewable in cost reports.
Apply
`supabase/migrations/20261031050000_tailor_source_plan_defaults.sql` after the
costing migration to expose inventory rate defaults. Its former task-conversion
workflow is superseded by the independent-workflows migration below.

Apply `supabase/migrations/20261031030000_tailor_production_costing.sql` manually
after the original-floor restoration SQL before using the new batch flow.
Then apply `supabase/migrations/20261031060000_tailor_independent_workflows.sql`.
**Mark Received** deducts only the actual fabric metres from Online fabric
inventory, with an idempotent request and revision check. Partial receipts record
only the additional metres used in that receipt (zero is allowed after the first
receipt). Production does not add finished stock or post wages.

Every outfit batch card in **Production** now has **Predicted vs actual cost
breakdown**, also available in **Cost reports**. It compares frozen planned fabric
usage/rate, fabric cost, cutting/stitching, accessories, packaging, other costs,
carried cutting cost and total against that exact batch's receipts. Predicted
cost per planned piece and receipt cost per accepted piece show their different
denominators. Final variance is shown only for completed batches; partial receipts
are explicitly to-date, and cancelled estimates are historical, not commitments.
Missing receipts/amounts are never displayed as zero actual costs.

Independent receipts still contain **estimated labour** and plan-allocated extras,
not actual paid tailoring or independently verified extras spend. The breakdown
labels that limitation rather than treating estimates as actual payments. Historical
labour earnings are not bank verification either. Parent/child carried costs must
not be summed twice. This view makes no stock, payment or cost-record changes.

Ledger production edits send correction fields only, excluding the create-only
`type` field. New production logs still save `type: production`; approved/received
stock identities and quantities remain locked, and separate QC approval is
unchanged. Server errors keep the edit open. Validate with
`node --test scripts/tests/tailor-ledger-edit-ui.test.mjs scripts/tests/tailor-production-costing-ui.test.mjs`;
the isolated independent-workflows SQL suite covers audited corrections and stock
locks. No additional database migration is needed for this UI correction.

Tasks offer **BR**, **FC**, and **Custom size** (one label, no measurements).
Starting/submitting tasks never deducts fabric. New task ledger entries remain
pending until final admin QC approval with photos (all three for finished work;
one fabric proof for Cut). Only then are accepted finished quantities added once.
Online channels add size-wise Online Readymade stock; BR/FC create immutable
**Tailoring stock** receipt references in the selected store's Stock category.
These references are not sellable inventory: no barcodes, labels, checkout,
transfers, valuation or quantity-edit actions. Cut-only and rejected work do not
add finished stock. Approval retries cannot add it twice; received receipts cannot
be deleted/rejected or have their production quantities rewritten.
Historical ledger entries are not replayed into stock, and existing linked
costing batches remain read-only. Payments/sign-off history is unchanged.

Live QC submissions preserve the exact saved source-task product name, product
ID and order reference (including legacy snake-case fields). Display cleanup is
for labels only; it must not change the identity submitted to the transactional
QC writer or merge distinct saved task names.

QC approval failures remain visible beside the failed ledger row, rather than
only in the transient notice above the page. Unlinked Online entries can be
matched explicitly to an existing Online Readymade outfit there. This uses the
audited ledger correction action with the selected outfit's exact ID and saved
name; it does not approve QC or add stock. Review the corrected entry and press
Approve separately. If the correct outfit is absent, create it in Readymade
inventory and refresh; never select a different style to bypass validation.

When replacing ledger QC photos, remove the old photo, then choose **Take photo**
for a live camera preview and **Capture**. The separate image-picker icon still
opens the gallery. Admin and staff use the same camera component as Live QC;
allow browser camera permission when requested. A native device-camera picker
is only a fallback on unsupported browsers or an explicit error recovery action,
and desktop browsers may treat that fallback as a file picker.

Material rates are frozen server-side at planning. Production labour is an
estimate for costing, not a wage payment or ledger earning; actual wages remain
in the separate task ledger. Reports show actual fabric plus estimated labour
and allocated extras. Historical carried-cost reports remain intact; do not sum
legacy Cut and child Stitch totals as separate outfit costs.
An unconfirmed save retains its exact request for retry and blocks
navigation/new writes until resolved. Keep that tab open; closing/reloading it
discards the in-memory retry draft. After a conflict, review the refreshed
remaining sizes and reconfirm the receipt.

Shopify approval cards and style pickers use one shared, cached image metadata
request rather than one Shopify lookup per card. Exact variant/SKU images are
preferred where verified; existing inventory/Setup images remain fallbacks.
Missing images and unresolved identity/API failures are visible. Click an
approval thumbnail for a larger preview; **Refresh product images** refreshes
cached metadata.

### Read-only JSON export from the separate Firebase Tailor Floor

Cloud Firestore's Data tab does not offer a JSON export. To export the separate
`tailordaily` project's `config`, `ledger`, `priority_tasks` and `settings`,
including their subcollections, use the existing local Google Cloud CLI:

```bash
gcloud auth login
node scripts/export-tailor-firestore.mjs --project tailordaily --output "$HOME/Downloads/tailordaily-export.json"
```

Sign in with the Google account that can read that Firestore project.
Authentication stays local; do not share access tokens or service-account keys.
The script uses only document reads and read-only subcollection discovery.
Native Firestore field types, document IDs and timestamps are preserved.
It writes a private JSON file only after all reads succeed and refuses to
overwrite an existing file. Its output parent folder must already exist.

Pause edits in the separate floor during export: pages are not a single
consistent snapshot. Normal Firestore read charges may apply. Keep the file
private; review settings for credentials before sharing. This does not import
anything into Supabase or replay stock/earnings. Validate duplicates/conflicts
and approve an import into the restored floor separately; do not use the
inactive replica import.

### Previous standalone replica trial (not the active Tailor Floor)

The trial replica's separate Supabase migration/storage is retained, but that
workspace is not mounted in the app. It does not contain the original built-in
floor's history. No Firebase export/import was performed. The cancelled unified
Production Tasks workspace also remains inactive.

### Online Product & SKU Master

The former **Outfits** tab is replaced by **SKU Master** for administrators
and owners. This is strictly the Online Readymade catalogue, not Master Offline.
Shopify is the SKU source of truth: existing codes such as `OG-BLCK-S` are
preserved exactly, with one canonical SKU for each product/size. No colour
variant hierarchy or generated replacement codes are introduced.

Manually apply `supabase/migrations/20261030090000_online_sku_master.sql` in
Supabase SQL Editor before using this screen. It creates separate, service-only
online mapping/audit tables and an online-only new-label SKU trigger. It does
not rewrite `fabrics.sku`, product names, stock quantities, historical orders,
existing labels, FC/BR records or reservations. No migration of live data or
platform listings happens just by opening the screen.

1. Select **Read SKUs from Shopify**. The app reads every Shopify variant page
   using the existing server-side Shopify connection; `read_products` access
   is required. Shopify product listings and inventory are never mutated.
2. Match each existing online product to its Shopify product. Sizes are read
   from Shopify's Size option or SKU suffix. Unknown sizes need an explicit
   choice; a known Shopify size cannot be silently assigned to another size.
   Missing/duplicate Shopify SKUs must be corrected before mapping.
3. Optionally enter FBA seller SKU aliases for each size. Suggestions come
   from existing FBA stock. The alias maps to the same canonical Shopify SKU;
   FBA records and marketplace listings are not rewritten.
4. **Preview & check conflicts**, review possible duplicate local products,
   then **Apply reviewed mappings**. Nothing is auto-matched or merged.
   Work in batches of at most 500 size variants; unselected records remain
   unchanged. Edits invalidate the preview. Concurrent changes require a fresh
   preview, and a conflicting batch makes no writes.

Online Inventory shows/searches canonical size SKUs, while retaining the legacy
name/SKU for reconciliation. FBA shows its seller SKU and corresponding standard
SKU. Existing mapped FBA aliases can be edited through another preview of the
same product/variant; reassignment of an already-owned product/size/SKU is
blocked rather than silently moving history to a different product.

New online labels use the mapped size SKU but keep unique physical barcodes.
Reprints can show the canonical online size SKU without replacing the barcode;
Master Offline label paths keep their existing identifiers. Applying mappings
alone never updates existing labels.

Online Shopify/Amazon matching uses canonical SKU mappings before legacy
aliases or name guesses. Products not yet mapped keep legacy behaviour; mapped
products require a known SKU rather than fuzzy matching. Dispatch refuses a
saved product/SKU conflict for explicit review. Mapped FBA dispatch uses the
mapped size and refuses ambiguous FBA stock rows or substitution of another
size. Applying mappings never backfills or re-deducts historical orders.
Legacy order-alias backfills cannot override a standardised product or claim
its SKU; manage those identities in SKU Master instead.
Before the SQL is installed the app reports missing SKU setup and retains
legacy inventory/matching, rather than claiming standardisation has succeeded.

#### Multiple Shopify listings sharing one inventory item

The **Combine listing names into one stock item** panel supports intentional
duplicate Shopify listings without merging physical inventory records. Install
the additive `20261105000000_online_listing_combinations.sql` migration before
using it. It adds private listing links, variant identities, decisions and audit
records; existing stock and business rows are preserved.

1. Select **Read SKUs from Shopify**, then expand **Possible combinations**.
   Suggestions are only title/SKU-family hints, not confirmed matches.
   Alternatively, search and select any listings manually, up to 50 at once.
2. Choose the exact existing **Main inventory name / shared stock item**.
   The existing inventory name remains the main name; Shopify titles are retained.
3. Select **Preview combine** and review the listings and size-wise stock.
   Proposed quantities equal the chosen item's current quantities: Shopify
   listing quantities are not summed, and no stock is added or deducted.
4. Select **Confirm combination - stock unchanged** only after reviewing.
   Shopify verifies the current titles/variants on preview and confirmation.
   Concurrent stock/mapping changes require a fresh preview.
5. Use **Keep separate**, then confirm its preview, to remember that a suggested
   group should not be combined. This hides that suggestion; it does not unlink
   existing mappings or prevent a later manual selection.

Confirmed listings resolve to the same existing inventory ID for future Shopify
matching and stock reconciliation, and exact listing names can resolve pending
unlinked Online QC approvals. Approval remains a separate action. Existing
saved product assignments, historical orders, barcodes, physical quantities and
Shopify listings are not rewritten. Distinct physical stock records remain
separate; combining their quantities is not part of this tool.

Unlike the canonical SKU editor above, listing aliases support missing SKUs
through verified exact titles. Combining requires supported sizes on all
variants; listings with more than 100 variants require separate review and are
rejected rather than partially mapped. Conflicting title/SKU/variant ownership
is rejected, and an existing link cannot be silently reassigned to another stock
pool. Keep different cuts and colours separate.

#### Shiprocket pickup / in-transit stock deduction

**Settings → Integrations → Shiprocket pickup-based stock** provides an explicit
cutover from Shopify fulfillment-based deduction to verified courier pickup.
Install `20261105010000_courier_pickup_stock.sql` first. The migration defaults
**disabled**, preserves business rows, and does not replay orders or change stock.
No new deduction policy starts until an administrator enables it.

Setup:

1. Generate a strong random token, for example `openssl rand -hex 32`. Add it
   as the server-only `SHIPROCKET_WEBHOOK_TOKEN` environment variable in Vercel
   (and your local environment for local testing). Do not use a `NEXT_PUBLIC_`
   prefix or save this token in the browser's legacy integration credential fields.
2. Deploy the application with that environment variable.
3. In Shiprocket, open **Settings → API → Webhooks**, enter
   `https://app.poshakhfabrics.com/api/courier/tracking`, enable it, and enter
   the identical token in the webhook security-token field. Shiprocket sends
   it in `x-api-key`. This integration requires that token even though Shiprocket
   describes it as optional. No token belongs in the callback URL.
4. Ensure the existing Shopify connection has order/fulfillment read access and
   that Shiprocket attaches the shipment AWB and fulfillment items to the correct
   Shopify order. Confirm inventory listing/SKU mappings.
5. In **Shiprocket pickup-based stock**, select **Enable pickup-based deduction**.
   The screen reports token availability but never returns its value.
6. Verify a real outbound pickup: only its exact AWB's fulfilled items should
   deduct. Check **Updates needing review** and stock history. A callback accepted
   with HTTP 200 means durably received, not necessarily successfully deducted.

While enabled, order receipt, payment, label creation, **Ship Now**, pickup
scheduling and Shopify fulfillment alone do not deduct Shopify stock. Outbound
**Picked up** and **In transit** callbacks qualify. The server verifies the
external order number, imported Shopify order ID, successful Shopify fulfillment,
AWB, inventory mapping, sizes and quantities; callback quantities are never
trusted. Split fulfillments deduct only their verified item quantities. Repeated
pickup/transit updates for the same AWB cannot deduct twice. Stock must be
available; insufficient stock rolls back the entire shipment transaction.
Amazon/Myntra policies remain unchanged.

Unmatched orders/AWBs, missing mappings, Shopify outages, multi-package
fulfillments without item-to-package allocation, and stock conflicts remain in a
private durable inbox with the error. Correct the cause and use **Retry this
update**; the screen shows the latest 50 pending updates. Unknown or scheduled
statuses do not establish pickup. Returns/RTO callbacks never add stock. Tracking
events arriving before an order import can be retried after Shopify sync.
The webhook stores only stock-relevant tracking fields, not the full customer
payload. Invalid authentication/payloads and storage failures are not acknowledged
as success.

The cutover includes currently imported, unfulfilled, undeducted Shopify orders
and new orders created after activation. Historical fulfilled/completed orders
are excluded for manual review instead of silently re-deducted. Previously
deducted stock is never replayed. Prior manual partial/reversed dispatches require
reconciliation. Manual dispatch cannot bypass the courier policy; disabling is
blocked while a courier order is partly deducted. Disabling restores the normal
Shopify policy for orders that have no courier shipment history.

Validation:
`node --test scripts/tests/courier-stock.test.mjs` and the isolated
`scripts/tests/tailor-independent-workflows-sql.test.mjs` suite. A real Shiprocket
callback still needs to be verified after production deployment and account setup.
No Shiprocket API login credentials are required for this webhook receiver.

### Shipping Stats

Readymade administrators/owners have a **Shipping Stats** tab with clickable
status totals, platform/search filters, a stock-review filter and a paginated
order list (50 per page). It reads all imported Readymade orders, not only the
home dashboard's limited order set. Search covers order/customer/item/AWB.
Totals count orders once, not courier callbacks; mixed or partially fulfilled
orders have their own bucket and individual AWBs remain visible.

The latest **received** Shiprocket callback per AWB takes precedence over saved
order status. Older pending stock failures remain flagged even after a later
delivery callback. Missing or ambiguous order links appear separately, never
guessed from customer names. Shopify fulfillment without tracking is labelled
**Shipped - unconfirmed**, not proof of pickup or delivery. Historical orders
without callbacks use saved order records; the tab does not backfill Shiprocket
history or assume stock was deducted because a delivery event arrived.

Use **Refresh shipping stats** to fetch current saved data. Loading happens only
when the tab opens or refresh is requested, with no background polling or external
courier API calls. Failed refreshes show an explicit error and mark an existing
snapshot as stale. No shipping status, stock or orders are changed by this screen.
The authenticated `/api/shipping-stats` endpoint permits only admin/owner reads.
**Check Shopify order coverage** explicitly performs a read-only comparison of
saved Shopify IDs against all orders currently accessible to the connection.
It reports unmatched IDs, missing saved identities, duplicate identities and
whether `read_all_orders` is granted. Without this scope, Shopify normally limits
reads to the most recent 60 days; the accessible count is not a lifetime total.
Saved older orders remain visible. Neither this check nor Refresh imports orders
or replays stock deductions. Coverage errors never publish partial counts.
The admin/owner endpoint is `/api/shipping-stats/coverage`.
Run `node --test scripts/tests/shipping-stats.test.mjs scripts/tests/shipping-coverage.test.mjs`
for focused validation.

### IDFC Excel statement preview and import

Admin/owner users can select an original `.xlsx` statement in **Finance**.
Select **Preview Excel
statement**, review its actual coverage, statement credits/debits, opening/closing
balance, every transaction (25 per page), duplicate count and any conflicts, then
explicitly confirm the new transactions. The whole workbook's transaction table
is imported, not just October; the October review still filters its own month.
The account comes from the workbook header, not a manually selected default.
The source file is not saved to the server or committed.

The admin/owner, same-origin `/api/finance/import-xlsx` POST endpoint accepts only
unencrypted `.xlsx` files up to 3 MB, 5000 transactions and bounded archive sizes.
It validates dates, exact-paise amounts, chronological running balances and
statement summary/footer totals when present. Header-period differences are
warned about; actual transaction coverage is shown instead of inventing missing
rows. Invalid or internally duplicated transactions block import.

Preview is read-only and expires after 15 minutes. Confirmation re-parses the
same signed file and rechecks every page of existing account/date rows. The
existing `(account, txn_date, particulars, debit, credit)` identity skips
duplicates; contradictory known balances or ambiguous existing identities block
import. All new rows are inserted in one atomic, conflict-ignore statement.
Repeating an import cannot overwrite previous classifications, notes or flags.
No new database migration is required.

New rows use source `idfc-xlsx` and remain unclassified, with no automatic revenue,
owner-capital, internal-transfer or expense decisions. Finance's classified
cashflow and planned-spend totals exclude these rows until classified; the raw
October bank evidence still includes them. Descriptions can suggest settlement
candidates, but do not prove order allocations. A Shiprocket/Bigfoot wallet top-up
is a cash movement, not an actual AWB shipping charge; never count both as costs.
The tracking webhook does not retrieve billing. Shiprocket shipment/account
statement retrieval requires a separate authenticated API connection or billing
export; neither is added by a bank import.

Validate with `npm test -- --bank-statements-only` (also included in the normal
`npm test` command). No live writes occur in these synthetic-fixture tests.

### October 2026 financial evidence review

The October Review navigation tab has been removed. Imported bank transactions,
Finance's Excel upload and existing ledger records are retained. The read-only
October evidence endpoint and component remain available in source, but are not
linked from navigation.

The retained evidence implementation reads live Shopify orders
created during 1-31 October 2026 in India time, compares exact imported Shopify
IDs and current fulfillment AWBs with saved courier callbacks, and displays every
purchased product/size/quantity and discounted line total. The read-only
`/api/finance/october-review` route never imports or modifies orders, costs, stock,
payments or bank rows. Loading is explicit with no polling; source errors stop
the result instead of substituting zero totals.

Gateway names, not Paid/Unpaid, classify payment types. GoKwik PPCOD is
**Mixed / review**; generic/manual gateways remain unknown without enough evidence.
Successful Sale/Capture transactions count collections; authorizations, failures
and voids do not. Successful Refund transactions count refunds separately.
October-created order cohort lifetime totals are distinguished from October-dated
transactions for that cohort; neither is an all-business October cash ledger.
Current Shopify values include subsequent edits/refunds, not a frozen month-end
snapshot. Cancelled booked value is separate, not assumed zero-cost business.
Money is calculated in integer paise and mixed currencies fail explicitly.

October bank credits/debits are imported statement evidence only, not additional
revenue, order matches or automatic expenses. Gateway/courier descriptions flag
possible settlement credits but never match an order without payout allocation
evidence. Owner capital/internal transfers are excluded from those candidates.
Missing October statements show missing coverage, not zero income.

Recorded unit costs, including the Shopify import's possible INR 600 default,
remain unverified. Dated production receipts and approved tailor-work ledger
amounts are shown separately; they are not added together or automatically charged
to October sales. Work value is not proof of tailor payment. **October tailor
payments** separately reads nonvoided/nondeleted Tailor Floor `payment` entries
by their payout date, showing tailor, amount, recorded note and work-period dates.
These are recorded payouts, not missing payment evidence. The source currently
has no structured payment method or bank reference, so no cash/UPI method or
bank match is invented. Payouts may settle earlier work: they are never added to
approved work costs or bank debits, and monthly work minus payouts is not presented
as a closing balance or sold-stock COGS. No verified order
profit is calculated until shipment invoices, gateway settlements, COD remittances,
bank allocations and sold-stock cost allocations are available. The next imports
needed are displayed in the review. No database migration is needed.
Validate with `node --test scripts/tests/october-reconciliation.test.mjs`.

### Performance tab removal

The **Performance** tab and its dashboard are removed. Home, Trends, Financial
and Finance remain available, and order and bank transaction records are
unchanged. No SQL migration is needed for this screen-only removal.

### All Inventory screen removal

Only the **All Inventory** tab and its combined dashboard are removed.
Readymade Inventory, Master Offline Stock, Stock History, physical labels,
barcode scanning, stock deductions and billing remain available. Shared
inventory APIs and all stock records are unchanged. No SQL migration is needed
for this screen-only removal.

### Previous Readymade Tailor Floor retirement

This describes the earlier retirement, now superseded by the restoration above.
Readymade Tailor Floor navigation, live tasks, assignments, production logging,
QC approvals and its APIs were retired. The old production-page URL returned to
the main app. Historical Tailor Floor production mirrors remain in the database;
Production Line is also retired. No records, material balances or reservations are deleted.
Online order creation no longer calls the retired task-registration API.

**Master Offline is not retired:** customer stitching jobs, measurements,
material photos, billing, payments, Received / Trial / Delivered stage QC and
receipts continue to work.

Apply `supabase/migrations/20261030070000_retire_readymade_tailor_floor.sql`
manually in the Supabase SQL editor before deploying. It is separate from the
franchise and optional private-photo migrations. It prevents retired task
writes, including stale clients, while retaining historical records. Shared
stock availability, online order dispatch/cancellation reconciliation and
checkout helpers remain installed; some intentionally retain historical
`tailor_*` names. Existing pending production or reserved stock is not silently
released or counted as new stock: reconcile any outstanding work explicitly.

### Readymade Production Line retirement

The **Prod Line** tab, stage editor and fabric-to-outfit batch creation/receiving
forms are removed. The main app no longer loads production-line records or the
unused sample list for that screen. Samples itself remains available.

After the Tailor Floor retirement SQL above, manually apply
`supabase/migrations/20261030080000_retire_production_line.sql` in the Supabase
SQL editor before deployment. Both `production_line` and `production_batches`
are preserved read-only, with writes and truncation blocked even for stale
clients. No fabric deduction, finished-stock addition, reversal, reservation
release or historical status change is performed by retirement.

Historical batch costs remain readable by order pricing, trends and finance
reports; existing cost and liability calculations are not rewritten.
Master Offline customer stitching, measurements, payments, billing and stage QC
are unchanged. Continue using the existing inventory receipt/approval workflow
for new finished stock, not the retired production batch forms.

### Franchise retirement

Franchise screens, admin hub, login-key access, billing endpoints, transfers,
scanner sale handoffs and franchise order editing have been removed. Old signed
franchise sessions are rejected. Only Online, FC, BR and FBA remain active
inventory locations; dashboard totals exclude archived franchise stock.
Existing franchise balances are **not** moved into another store or treated as
saleable stock. Historical movement labels, invoice references and read-only
inventory diagnostics remain available to administrators.

Apply `supabase/migrations/20261030060000_retire_franchise.sql` in the Supabase
SQL editor before deploying. It is independent of the optional private-photo
migration. It retains all rows and tables, revokes browser access to retired
tables and franchise billing RPC access, freezes retired records and blocks
mutations of franchise-located units (including stale clients/direct RPCs).
Shared expenses/variation orders are frozen only where `franchise_id` is set.
Active stock, billing and QC workflows are unchanged. No blanket database push
or historical-data deletion is needed. Old migrations are retained for schema
history; they are not instructions to re-enable the feature.

### Hosting usage safeguards

Master Offline stock thumbnails use browser lazy loading. Branch photo requests
select only image/type fields rather than the full product document. Images
remain authenticated and browser-private; stock quantities are not cached.
Realtime order/customer/price/expense events no longer refetch the shared online
catalogue; stock-table changes and explicit inventory refreshes still do.
Bursts preserve stock invalidation even when followed by non-stock events.

These are request-reduction measures, not a guarantee of staying within a hosting
allowance. Monitor total Active CPU and invocations by route in Vercel, establish
a representative daily baseline, and configure usage/spend notifications before
increasing traffic. A team spend limit configured to pause service is an outage
trade-off, not an availability guarantee. Moving catalogue photos to storage/CDN
requires a separate access-policy and migration decision; do not make customer
or QC photos public.

#### Private catalogue photo rollout

The optional `CATALOGUE_PHOTO_STORAGE_ENABLED=true` server environment variable
enables private Supabase Storage copies of JPEG/PNG/WebP catalogue photos (up to
10 MiB). It is **off by default**. Install
`supabase/migrations/20261030050000_private_catalogue_photos.sql` in the Supabase
SQL editor before enabling it; do not blanket-push unrelated migrations.
This creates a private `catalogue-photos` bucket, service-only metadata and
source-photo invalidation triggers. It does not change stock, receipts, orders,
original photos or customer/QC photo access.

To prewarm existing inline product photos without a burst of first-view uploads:

```sh
node --env-file=.env.local scripts/warm-catalogue-photos.mjs
CATALOGUE_PHOTO_STORAGE_ENABLED=true node --env-file=.env.local scripts/warm-catalogue-photos.mjs --apply
```

The first command is read-only. Keep the service-role key local; never send it
to the browser. The apply command copies photos sequentially and can be rerun:
objects are immutable/content-addressed, and registration checks the exact
source under a row lock. Original images are retained for safe rollback.
Replacing/removing a photo invalidates its metadata; stock-only edits do not.
New inline photos acquire their private copy on first authenticated image view.

After prewarming, enable the variable in Vercel and deploy. Catalogue responses
batch one-hour signed links for stock thumbnails, bypassing the Vercel photo
function for stored photos. An expired thumbnail retries the authenticated
endpoint for a fresh link. Signed display URLs are separate from saved image
fields, so editing a product never persists an expiring URL. Original proxy
links remain for scanner/detail/other existing views. Remote image URLs and
unsupported inline formats retain their previous behavior.

Disable the variable and redeploy to roll back without restoring any data.
Storage errors are reported (503), not silently represented as missing photos.
Previously issued links remain usable until expiry; private does not mean
instant revocation of a copied signed link. Retained originals and superseded
private objects use storage space; review Storage usage alongside Vercel CPU.
No automatic photo deletion is performed.

### Simple Online Readymade stock

Apply `supabase/migrations/20261027020000_simple_online_stock.sql` before
releasing the simplified inventory UI. It requires
`supabase/migrations/20261021000000_tailor_live_start.sql` first; if that migration
has not been installed, apply both in that order. The earlier migration defines
the Live-start/undo functions used by the manual-stock entry points.
Stock cards show the saved piece count,
with size-wise **+ / -** quantity controls. No invoice is required for a manual
correction; purchase invoices can still be linked using the optional section.
Apply `supabase/migrations/20261028000000_online_readymade_manual_stock.sql`
for barcode-optional Online Readymade corrections. Manual piece additions do
not generate labels, and removals use the saved size quantity rather than
barcode counts or label reservation/transit status. Available online labels are
retired on removal (including stale excess labels); reserved, in-transit and
branch labels are left unchanged. Changes remain admin-only, transactional,
audited and retry-safe, and cannot make stock negative. Invoice-linked purchases
still create labels; fabric adjustments, transfers and Master Offline barcode
sale rules are unchanged.

Tailor Floor no longer has a Stock tab. In the legacy workflow, starting/undoing work and approving QC
record production usage, progress and costs only: they do not issue/return
inventory, create finished-stock labels, reserve pieces, or mark Myntra orders
as shipped. Add legacy finished pieces manually in Online Readymade inventory.
The independent **Production & costing** receipt deducts fabric only. New task
QC approval adds finished stock (BR/FC reference-only), as described above.
Do not manually duplicate either automatic adjustment.
Pending platform orders neither reserve stock nor create automatic shortage
tasks. Confirmed Shopify/Amazon merchant dispatches still deduct stock once.
Amazon FBA and Master Offline checkout rules are unchanged.

Admins can review **Tailor Floor > Tasks > Order-based stitching suggestions**.
This read-only list uses imported unfulfilled Shopify and Amazon MFN orders,
reviewed SKU/size mappings and Online Readymade size stock. It pools both channels
so ready stock and queued/live online tasks (including pending QC) are not counted
twice. Cut-only work, branch tasks and independent Production & costing batches
are excluded. Missing/ambiguous mappings, partial/unknown fulfilment and invalid
quantities are shown explicitly and block approval rather than producing a
misleading zero or incomplete task. Refresh after fixing mappings or importing
orders; the checked time is not a guarantee of upstream platform sync freshness.

**Approve & create task** requires confirmation and queues only the reviewed
shortage. The server rechecks the full preview revision and the database rejects
concurrent/stale approvals atomically. Retries reuse their request ID. Nothing is
reserved, fabric is not deducted, and production does not start. Tasks are pooled
online supply (mixed-channel tasks appear under Shopify / Website), not individual
order reservations. Their source orders and reviewed quantities are retained.
Review the normal task rate/work type before starting; subsequent cancellations
do not automatically cancel approved work. Existing manual tasks remain editable.

Apply `supabase/migrations/20261116000000_tailor_order_shortage_review.sql` before
deploying this feature. It adds service-role-only read/approval functions; it does
not backfill tasks or alter stock/order-sync behavior. A missing migration displays
an explicit setup error in the suggestions box. Targeted tests:
`node --test scripts/tests/tailor-order-shortages.test.mjs` and
`node --test --test-name-pattern=shortage scripts/tests/tailor-independent-workflows-sql.test.mjs`.

The migration releases old Tailor Floor commitments without rewriting stock
totals, orders, stock events or historical reservations. Existing tasks remain
for review. Previously recorded production stock is not automatically undone;
correct counts manually if needed. Historical Tailor Floor records are retained
in the database; the original floor has now been restored as described above.

### Designed A3 price tags

The shared physical-label dialog now offers **Download A3 price tags** as well as
the existing QR/barcode label print button. It opens after stock is received, or
after an approval succeeds. For existing stock, choose **Print** / **Print
selected** / **Print All**, then **Reprint existing labels** to open the dialog.
Downloading does not create labels or adjust stock; use approved, registered stock.
New-product receipt labels stay open until **Done**, before returning to inventory.

Choose mixed backs or orange, red or green, set **Copies each**, then download.
The PDF contains front/back page pairs on A3 portrait, up to 25 finished
2 x 3 inch tags per sheet, 3 mm edge-extended bleed and outside cutting marks.
Mixed backs are assigned by barcode and mirrored across columns for long-edge
duplex printing, so copies and reprints keep the same colour. Partial sheets
leave unused front and back positions blank. Each download supports up to 500
tags; split larger selections.

Fronts use the supplied cream/logo/floral artwork and browser Arial/sans-serif
text at 300 DPI. Product name, saved product type, size (when applicable) and
saved INR selling price are included. Fabric rolls show the per-metre price;
fixed pieces show their actual saved length and total price at every location.
Readymade/accessory prices remain per piece.
Price basis is printed explicitly. Missing selling prices are held back and
listed; a missing type or unreadably long name blocks designed-tag generation
with an error rather than printing incorrect/truncated information.

Send the PDF to the printer at **A3, 100% / Actual size, duplex long-edge**.
Artwork is RGB; ask for a colour and alignment proof before bulk printing.
No new SQL migration or font installation is needed for this feature.

### Master Offline sales

On **Home**, Needs Attention and the lists below it start collapsed with counts.
Tap a heading to expand it, then tap an order row to open that order's details.

#### Temporary maintenance lock

Master Offline is live: `MASTER_OFFLINE_PAUSED` in
`src/lib/offline-maintenance.ts` is `false`. To temporarily pause it, set the flag
to `true` and redeploy; set it back to `false` and redeploy to restore access.
This is a reversible application lock, not a database migration: no orders,
customers, measurements, stock, drafts, finance records or account permissions
are deleted or rewritten.

When paused, the maintenance screen never mounts the active offline workspace, so its
database loads, realtime listeners, incoming-transfer polling and child reports
do not start. Admins can return to Readymade; Offline-only accounts see the pause
notice rather than gaining Readymade privileges. Both scanner entry points stop
offering Offline sales.

During a pause, middleware returns `503` with `code: MASTER_OFFLINE_PAUSED` and `Cache-Control:
no-store` before entering dedicated `/api/fc/*` and `/api/team/*` handlers.
The shared readymade endpoint still serves online product/fabric images, but
not offline catalogue lists, branch photos, bills or writes. Offline-only
sessions cannot use shared non-auth APIs during the lock. Explicit FC/BR query
requests to shared inventory/barcode APIs are also stopped.

Readymade, FBA, Shopify webhooks and existing admin online inventory tools retain
their normal behavior. This is not a global freeze on FC/BR stock movements
through shared admin inventory tools, nor a change to Supabase permissions.
Requests that are rejected still count as lightweight requests; saved database
data does not itself execute Vercel functions. Close or refresh all already-open
Offline tabs after deployment: old JavaScript can retain direct Supabase
subscriptions until the tab unloads. No new polling is added to enforce the lock.

Run `node --test scripts/tests/offline-maintenance.test.mjs` for request gates,
no-effect workspace rendering, online compatibility and reversible flag checks.

#### Unified stock-first billing

Camera scanners start only after **Start camera** is tapped, prefer the rear
camera without requiring it, and release capture when stopped or closed.
If Android Chrome blocks access, use the site controls beside the address:
**Permissions → Camera → Allow**. Also check **Android Settings → Apps → Chrome
→ Permissions → Camera**. Open the HTTPS app directly in Chrome rather than an
in-app browser or a phone's plain-HTTP LAN development address. Tap **Retry
camera** after correcting permissions; close competing camera apps/tabs if the
camera is busy. Physical scanners and typed codes remain available.
Validate camera permission/retry/cleanup behavior with
`node --test scripts/tests/scanner-camera.test.mjs`.

After the existing offline inventory/sales migrations, apply
`supabase/migrations/20261029000000_unified_offline_checkout.sql` before releasing
the new **Orders → New Bill / Order** flow. Apply the product-group/photo migrations
below first if they have not already been installed. Never run a blanket database
reset or reimport existing stock. This rollout does not regroup or change existing
inventory quantities.

The default form combines fabric (metres), suit sets and readymades (pieces/sizes)
in one cart. Search by name/variation, choose a photo/size, or scan a barcode.
The form uses **Customer → Stock → Stitching → Payment** steps with direct step
buttons and Back/Next navigation. Entries remain mounted when switching steps.
The stock picker, stitching cards, photos, measurements and discount panel can
be collapsed independently. Compact job summaries show garment, material,
quantity, charges and measurement status; a sticky footer keeps totals and
navigation/save actions visible. Saving is only offered on the Payment step.
Saved order details use **Stock → Stitching → Payment**, with collapsible stock
and job details and a visible warning for unsaved measurement/reference edits.
Saved product-bill corrections use Customer → Products → Review → Payment;
previous payments remain recorded and correction, return and refund confirmations
are still required. Older combined bills keep their stock and tailoring together.
Migration `20261129000000_legacy_stock_delivery_guard.sql` permits the final
stock delivery on a fully paid combined bill after all its tailoring jobs are
delivered; it does not change existing orders on installation.
In Stock, **Batch scan stock** keeps the scanner open for multiple labels using
a physical scanner, typed codes or the optional camera. Labels are queued and
validated sequentially; duplicate reads are ignored, failures remain visible
with individual Retry buttons, and successful labels remain in the bill. Wait
for queued checks to finish before Done scanning. Fixed-piece scans use their
actual labelled metres on separate lines. By-metre roll scans start with a blank
quantity; enter the actual purchased metres before payment.

#### Clothing sizes and product type editing

BR/FC shirts, kurtas, tops, dresses and kurtis accept opening quantities by size,
including custom numeric sizes and Free size. Opening stock still goes through
barcode receipts and staff/manager approval; saving an item does not bypass this.
Adding stock offers standard sizes as well as existing sizes. Online transfers
keep their branch-local size breakdown, shown on stock cards and item details.
An empty primary breakdown falls back to the saved alternate breakdown, never
to the Online stock pool.

Administrators can change an item's product type between piece categories.
For a colour group, the type changes atomically for all colours. Quantities,
size counts, costs, selling prices and barcodes are preserved. Fabric metres
cannot be reclassified as pieces or vice versa. Apply
`20261118010000_stock_editing_and_sizes.sql` for the additional clothing types
and private, admin-only editing function. Rehearse with
`node scripts/install-stock-editing-and-sizes.mjs`, then use `--install`;
the installer verifies existing inventory is unchanged.

New product types notify other open screens and staff devices immediately.
Focus/reconnection refresh and a five-minute visible-tab fallback recover missed
notifications. Metadata saves compare numeric JSON stock values rather than
formatted metre strings, retaining stock and colour-group conflict protection.

#### Fabric selling lengths and pre-cut labels

Apply `supabase/migrations/20261104030000_fabric_selling_lengths.sql` after the
existing checkout/material/draft migrations. It adds private settings and audited
request tracking without changing existing stock, barcodes, bills or customers.

Open a fabric's **Print Label**, choose **By metre** or **2.5 m pieces**, then
**Print labels**. The app saves the choice, registers any unlabelled stock and
prepares existing barcodes automatically; no separate default or conversion
steps are needed. By metre retains each existing barcode and permits measured
cuts. The 2.5 m option splits longer labelled stock into separately tracked
2.5 m pieces, reuses matching piece labels and includes a separate label for
any shorter remainder. Attach the labels to the matching physical cuts and
replace obsolete labels. Existing smaller pieces are not combined into a roll.
The same flow works in Online, BR and FC, only for available stock at the selected
location. Failed steps can be retried without repeating completed conversions
or creating duplicate cuts; reload labels to pick up concurrent stock changes.

In Master Offline, open a group and choose **Select products to print**, then
select the variations you want and choose **Print selected**. Alternatively,
use **Select (print / send)** to select whole groups or individual variations.
For multiple fabrics, choose
**All by metre** or **All 2.5 m pieces** once and use **Print all fabric
labels** for one combined print or download. Empty variations are skipped and
reported. Up to four independent fabrics are prepared at a time, with progress
shown. If preparation fails, in-flight work finishes before retry is offered;
retry resumes without repeating completed updates. The choice changes the
selected fabrics' selling-label formats and can split existing rolls; attach
the resulting labels to the matching cuts.
Label stock reads omit movement history, and large print jobs load prices in
parallel batches. If a price batch fails, printing remains blocked until prices
can be loaded successfully.
Other product types in a mixed selection use their separate label controls.

Prices remain stored per metre: at Rs 400/m, a 2.5 m piece prints Rs 1,000 / 2.5 m.
Barcode print previews, barcode PDFs and designed A3 tags share the calculation.
Preparing labels leaves aggregate stock and historical bills unchanged; it is
not a sale or a receipt. Fixed pieces must still sell, return and transfer in full.
For Online-to-BR/FC transfers, enter the total metres: 5 m can use two scanned
2.5 m fixed-piece labels, or a suitable by-metre roll. A 2.5 m transfer from a
5 m by-metre roll leaves 2.5 m at source. The scan preview shows each label's
transferred and remaining metres; fixed pieces cannot be partially transferred.
Transferred branch photos fall back to their exact Online source when no branch
photo is saved, including already-received stock, without copying image data or
changing stock balances. A saved branch-specific photo takes precedence.
Apply `20261118000000_transferred_fabric_details.sql` to carry missing per-metre
cost, selling price, SKU, unit, vendor and fabric type into source-linked BR/FC
catalogue rows. Existing branch values (including zero) take precedence; stock,
physical-unit costs and invoices are not rewritten. Existing incomplete rows are
repaired too. Rehearse with `node scripts/install-transferred-fabric-details.mjs`
(rolled back), then apply with `--install`; both verify inventory preservation.
Updates are revision/quantity checked, audited and retry-safe. Split pieces keep
invoice and per-metre cost provenance; invoice-linked received cost is counted on
the original roll only, not again on every split piece.

Focused validation:
`node scripts/test-tailor-workflow.mjs --fabric-selling-only`

Stitching cards have quick garment buttons, a compact charge/date/quantity grid,
and **Duplicate job** for repeat garments. A duplicate copies the source card's
quantity, total service charges, due date, references and measurement values to
a new independent card linked to the same material; it resets staff measurement
confirmation. Review copied charges and material before saving. Measurement
fields are grouped into body/upper garment, trouser/bottom, salwar, chudidar and
blouse/skirt sections, without hiding any available fields. Tab or Enter advances
between values. The same grouped worksheet is used in saved order details.
The scanner's existing cart opens this form with an **Add scanned cart** action.
Each stock line may have multiple **Add stitching / alteration** cards; use
**Stitching only — customer's material** when no shop stock is sold. Service and
design/add-on charges are totals for that card, not per-garment prices.

Under **Stitching jobs**, select **Material for the tailor** from stock already
added to the bill (or choose the customer's own material). Adding a service from
a stock line links it automatically. Each job keeps its own design photos,
measurement-sheet photos and measurements. For black Malai Cotton, link a Kurta
job to that purchased fabric. For a three-piece suit set, use the combined set
worksheet or link separate top and bottom jobs to the same set. Linking jobs
never charges or deducts the material again. Move/remove attached jobs before
removing their stock line. Saved job details show the purchased material and photo.

When the customer brings their own fabric, tap **✂️ Stitching only** on the
Stock step. No stock or barcode is needed. On the stitching card, add up to four
photos of the customer's fabric and its length or quantity (for example "2.5 m"
or "3 pc suit"). The tailor sees it as "Customer fabric · 2.5 m" with the photo.
Run `supabase/migrations/20261030020000_customer_fabric_jobs.sql` to validate
these fields and keep the photos out of order lists.

New stitching worksheets include the full top/dress/shirt, trouser, blouse,
skirt, salwar and chudidar measurement lists, including tuck point, cross
front/back and all bottom measurements. Every stitching card shows the complete
list regardless of garment/service; fill only the required fields and leave the
others blank. Changing the garment preserves entered measurements and resets
staff confirmation. Combined sets have separately named top/bottom fields.
Inches are the default, with a centimetres selector on
each job; switching units does not numerically convert existing values and
requires staff review again. Historical field names/values remain available.

Start typing the customer name to see existing name/phone suggestions. Selecting
one fills the phone and makes saved measurements available; an unmatched name
can be entered as a new customer. Discounts are checked after adding stock or
service charges. If the check fails, use **Retry discounts**; a selected discount
must be successfully quoted or removed before checkout.

Apply `supabase/migrations/20261029010000_customer_confirmed_measurements.sql`
after the unified checkout migration to enable reusable confirmed measurements.
It atomically syncs newly confirmed/changed job measurements to the customer,
including edits in saved pending jobs, and imports existing confirmed unified
jobs. Unconfirmed drafts, cancelled orders and payment/status-only changes do
not replace saved values. Each profile retains garment type, original units,
source order/job and confirmation time. New jobs automatically reuse the
matching garment profile (or latest confirmed profile), but always require
fresh staff review. Changing garments will not overwrite measurements manually
edited on the current card. Legacy measurements without confirmation/units are
preserved but are not automatically treated as staff-confirmed profiles.

Each stitching card has its own promised date, instructions, design photos,
measurement-sheet photos, units and editable measurements. Saved customer
measurements can be copied, but staff must review the values and units and
explicitly confirm them. Changes to values, units or measurement references reset
that confirmation. Pending measurements can be saved with the order and completed
from its details before work starts. Measurement sheets retain up to 1600 pixels
on their longest side; design references retain up to 1000 pixels. Each section
accepts up to four compressed photos.

**Read measurement photo locally** runs English OCR in the browser, with no external
AI service, API key or image upload for recognition. Rotate the photo upright and
crop out fabric/printed billing boxes before reading; use separate reads for
different columns. Raw text is editable. Suggested values start unchecked; choose
the exact garment field (or type a custom label), correct the value and explicitly
select units. Short labels such as `L`, `CF`, `CB`, `BN` and paired values such as
`13/2` are not interpreted automatically. Existing values require explicit
replacement permission; changing units cannot silently relabel preserved values.
Only reviewed design instructions are appended to existing notes. Applying
suggestions always resets measurement confirmation. Save pending-job changes
before advancing production; OCR cannot edit a job after work has started.

Handwritten slips, especially sideways photos with small writing, may yield poor
results. Keep the original attached and manually enter corrections rather than
trusting missing/misread values. This is assisted transcription, not reliable
handwriting understanding or sketch interpretation. Body photos must not be used
to guess measurements. Recognition does not send photos anywhere; saving the order
still stores its attached reference photos through the existing order service.

`npm run dev` and `npm run build` prepare same-origin worker/core files from the
existing Tesseract dependencies. The vendored English `tessdata_fast` model is
served at `/measurement-ocr/eng.traineddata.gz`; no runtime CDN is used. If a dev
server was already running before this feature was added, run
`node scripts/prepare-measurement-ocr.mjs` once. The reader needs no additional SQL;
it uses the existing unified checkout measurement/reference fields.

Review stock, service charges, any discount, paid-now/advance and balance on one
bill. The server snapshots actual stock names, prices, sizes and material photos,
and creates the bill with its stock deduction transactionally. A failed operation
does not leave a half-saved bill or a partial deduction. Retrying the same checkout
uses the same order/request IDs. Unconfirmed form edits never deduct stock.
After a connection interruption, retry the same form or check saved Orders before
starting a new bill.

**Bills & stitching** lists the new bills, including sell-only transactions.
Customer suggestions support mobile taps and scrolling without closing when
the name input loses focus; tap outside, move keyboard focus away or press
Escape to dismiss them.
Apply `supabase/migrations/20261030040000_stitching_stage_quality.sql` before
deploying stage QC (requires the unified checkout and customer-fabric migrations).
Each unified stitching job has a progress tracker and separate **Received from
tailor → Trial → Delivered** QC sections. Each stage needs at least one photo,
up to four; trial alone can instead be skipped with a recorded reason. Saved
checks retain photos, actor and timestamp and cannot be overwritten. Delivery
still requires full payment. Existing Ready jobs retain their earlier stages,
and already Delivered jobs do not need retrospective evidence. Historical
order forms retain their original workflow.

Stage QC is server-enforced, revision-checked, transactional and retry-safe;
photos are excluded from cached order lists while progress metadata remains.
Missing stage-QC SQL blocks updates with a setup error instead of silently
advancing without evidence. QC never deducts, returns or changes stock, prices,
payments or production references.
Open a bill to see its sold stock, references, measurements and separate
fulfillment controls. Record further payments independently of stitching.
Save reference changes before changing fulfillment/payment. Production references
lock once work starts; progress updates do not deduct material again. A new
material requirement must be billed explicitly, not hidden in a status change.
Partial delivery is tracked per stock/job line, while the original receipt remains
available for printing. Historical orders and their **Previous order forms**
remain separate; unified bills do not use the historical repricing/edit workflow.

Historical-order status, payment and photo saves report failures inside the
order instead of crashing the app. A stale-order conflict offers **Reload latest
order**; review the refreshed order before trying again. Updates are never
automatically retried against a newer revision. Delivery is disabled while
trial/QC photos are still saving, and failed photos are not shown as saved.

Whole-bill cancellation is an administrator action with a reason and explicit
refund confirmation. Stock is not returned by default. Select stock return only
when all material/items are physically present, unused and saleable; cut/used
material or work already started must never be automatically restocked. Partial
returns or edited/repriced sold lines are not part of this rollout.

#### Product groups and variations (Master Offline only)

Apply these migrations **in order** before using product groups:

1. `supabase/migrations/20261028010000_offline_colour_inventory.sql`
2. `supabase/migrations/20261028020000_offline_product_variations.sql`
3. `supabase/migrations/20261028030000_offline_group_id_compatibility.sql`
4. `supabase/migrations/20261028040000_offline_variation_photos.sql`
5. `supabase/migrations/20261203000000_variation_group_purchase_defaults.sql`

The third supports installations whose existing stock IDs use text instead of UUID
columns, without changing IDs or stock. If the first two are already installed,
apply only the third to fix `UNION types text and uuid cannot be matched`.
The fourth adds atomic per-variation photo saving. If the first three are already
installed, run only the fourth before deploying the smart-entry/photo update.
The fifth adds administrator-only group purchase defaults and requires the vendor
purchase invoice migrations.

The second upgrades existing fabric groups to support all offline categories.
Do not reapply the first alone after the second. Both require the existing branch
inventory, identity ledger and inventory operations migrations. They add per-store
parent metadata, transactional saves and audit history; they do not automatically
group, merge or change existing stock. Test a sample group before production rollout.

Administrators can choose **Stock → Group existing items**, select a category,
and choose a common-name suggestion or enter a name such as **Malai Cotton**.
Case-insensitive, whole-word matching finds existing entries. **Select all matches**
or tick individual items, then **Add selected matches**. Suggested variation names
remove the parent phrase: `Dark Blue malai Cotton` becomes `Dark Blue`.
Photos help distinguish duplicates: two Greens or an item named only Malai Cotton
must receive distinct, meaningful variation names before saving. No colours are
guessed, and duplicate records are never merged. Items with different spellings
can also be selected individually from the category's existing-item list.

**Add Item** offers standalone stock, a new product group, or a variation in an
existing group. Use colour, print, design, or a combination as the variation name.
Examples: Malai Cotton (Fabric) and Maheshwari Suit Set (Suit Set). Each group has
one category; existing group categories cannot be changed.

While typing a new standalone item's name, **Use name & price** offers same-category
existing items. It copies only name and selling price, never stock, photos, costs,
IDs or invoices. **Add variation to ...** offers matching groups. For ungrouped
items such as `Malai Cotton 1`, **Create group: Malai Cotton** also works when only
one matching item exists. Suggestions never group or merge anything automatically.
Selecting a group action carries the draft photo and selling price into a new
variation; opening quantity, invoice and purchase cost carry into the receipt
screen. Review the variation name and explicitly select any existing items to
include. Closing before saving restores the standalone draft unchanged.

Every variation in the group editor has its own **Camera / Gallery**, thumbnail
and **Remove photo** control, including newly added variations. Photos are
compressed using the existing image helper, previewed before save, and saved in
the same transaction as the group. Unchanged photos are not rewritten; blank
explicitly removes a photo. Photo changes do not alter quantities, costs or
invoices. Group-versioned image URLs prevent old thumbnails persisting after save.

Set the parent's default selling price per metre for fabrics or per piece/set for
other categories; a blank variation price inherits that default.
When grouping existing entries, their saved prices start as overrides to avoid
unintended price changes. Preview names, prices and stock totals before saving.
Administrators enter opening metres or pieces for each new variation, including
quantities per size where applicable; enter `0` explicitly for no stock. The
group, stock receipts and barcode labels save together. New non-fabric variations
can specify sizes such as `M, L, XL`; leave blank for one-size stock. Existing
stock and size breakdowns are preserved. Other stock can be received from its
variation card. Photos and costs can be edited per variation as before.
Administrators and owners can optionally choose a supplier invoice and purchase
cost for the group. These are defaults for future stock receipts, not changes to
existing stock, invoices or costs; review the invoice and cost on each receipt.
For grouped piece/set stock, the minus control requires the size to remove and
updates that size, the total and its available labels together. Held/transit labels,
excess removal and stale stock are rejected. Additions still use the receipt flow.
Parent names, descriptions, photos, defaults and overrides are managed through
**Manage variations / add variation**. Unlinking restores the original standalone
name and retains current stock and price.

Parents are display groups, not extra stock items. Cards show variation count.
Fabric totals show combined metres and full 2.5-metre pieces **per variation**,
never pieces made by combining different-variation leftovers. Piece/set totals
sum the children's size quantities. Search and stock filters show matching
variations; parent totals remain the whole product total.
Group selection selects the shown child records; expand a group to select or
deselect individual variations. Transfer and label operations still act on
the selected child records.

Each child keeps its existing ID, invoice/cost data, stock and barcode links.
Canonical child names become `Product - Variation`, so new sales, receipts and
stitching orders identify the variation; active label names are synchronised while
historical bills and sold label snapshots are not rewritten. Stitching fabric
selection offers the parent, then its variations. Parent default changes update
inherited prices only; overrides remain fixed. FC and BR groups are separate;
Online Readymade behaviour is unchanged.

**Export with quantities** provides variation-level rows. **Export product
summary** combines grouped variations, reports variation counts and category-aware
stock and price units, and shows `Varies` for mixed prices. Fabric summaries count
full pieces separately per child and include leftover metres. Standalone products
remain unchanged. Existing `colourName` and related JSON fields are retained
internally for compatibility with earlier stock records.

Master Offline Stock offers **Export CSV** (price list) and **Export with
quantities** (actual stock). Both export the selected store's catalogue sorted
by product name A-Z, with natural number ordering. Fabric selling prices are
converted from the saved per-metre price to a **2.5-metre price**; piece-item
prices are unchanged. Quantity exports count complete 2.5-metre fabric pieces,
with available and leftover metres in separate columns, and total all size
quantities for readymades. Zero-stock products remain visible. Exporting does
not change inventory, prices or reservations.

In Master Offline **Stock**, choose **Latest added** from **Sort stock** to show
the newest store catalogue entries first. It works with search and category
filters in FC and BR. This uses the entry's creation date, not its last edit or
restock date; entries without a valid date appear last.

Barcode checkout saves the bill, deducts size/total stock, and records each sold
physical piece in one database transaction. Repeating the same sale ID returns
the saved bill without a second deduction. FC and BR keep separate bill series.

Apply `supabase/migrations/20261026000000_offline_sale_integrity.sql` before
releasing the updated checkout. This migration changes functions/triggers only;
it does not rewrite old bills or deduct old sales again.

After checkout, the itemised bill opens automatically. Existing readymade sales
have a **View bill** action and **Print / Save PDF**. Missing historical names
can be displayed from unambiguous linked barcode records and are marked as
recovered; the stored bill and original prices remain unchanged.

Receipts use Poshakh's logo, emerald and ivory styling, itemised selections,
payment status and an India-time receipt date. Printing switches to a white,
ink-friendly layout and hides application controls. Store addresses, GST details
and return policies are not fabricated when they are not configured.

Receipts include phone 8484820051, contact@poshakhfabrics.com, and
www.poshakhfabrics.com with a locally generated website QR code. The QR asset is
`public/poshakh-website-qr.svg`; regenerate it if the website URL changes.

Saved stitching and combined orders also have **Print bill** in their order
details, including cancelled orders. This opens the branded receipt with saved
service, add-on, fabric and readymade charges; **Print / Save PDF** prints it
without changing the order, payments or stock.

Existing stitching orders can be edited even when older records have no
readymade items or add-ons (`null` lists). Under **Edit**, expand the garment's
**Customize** section to update measurements. Measurement changes preserve the
saved bill total and payment amounts rather than recalculating prices.

### Master Offline discounts

Apply `supabase/migrations/20261027000000_offline_discounts.sql` after the
existing offline sale/combined-order migrations before using discounts. No
offers are enabled by the migration and historical bills are unchanged.
If setup is missing, the UI reports it explicitly; undiscounted checkout still
works. Do not run `next build` while `next dev` is using the same `.next` folder.

The **Discounts** tab lets owners/admins create, edit and disable unique codes.
Cashiers can view and apply eligible configured offers. Draft presets cover
buy 2 get 1, welcome, repeat customers, VIP, win-back and spend-and-save; these
are suggestions to configure, not automatically enabled promotions.
Each offer supports FC/BR eligibility, dates, minimum basket, savings cap and
customer-history thresholds. Expiry is exclusive; timestamps are entered in
the browser's local time.

All Master Offline checkouts support one offer plus an owner/admin manual
rupee or percentage discount with a recorded reason. Manual percentage applies
to the amount **after** the offer. Buy 2 get 1 uses the globally cheapest
eligible readymade units: 3 units give 1 free, 6 give the 2 cheapest free.
Stitching and metre-based fabric do not count toward that promotion, but can
receive fixed/percentage discounts. Every sold/free piece is deducted from
stock normally.

Checkout ranks eligible offers by savings and requires the cashier to apply
one. Phone-matched loyalty uses completed `Paid`/`Delivered` FC/BR purchases,
their net totals less recorded refunds, and the latest purchase date;
cancelled and incomplete orders do not count. Indian +91/10-digit phone
formats are matched. VIP thresholds are configurable; birthday/referral
offers are not inferred without verified data.

Server-side checkout revalidates eligibility and calculates savings inside
the stock/order transaction. Invalid discounts or overpayments roll back the
entire sale. Receipts retain the applied offer/rules, actor and manual reason,
show gross lines, savings and net payments, and keep these snapshots if a code
is edited later. Discounted prices/items are locked after checkout: cancel
and recreate to reprice; payment collection and workflow still work.
Cancellation refunds the actual recorded net payment, not gross item prices.

#### Saree pairs and Buy 4, pay for 3

Apply `supabase/migrations/20261027010000_saree_and_fabric_offers.sql`
**after** the base discounts migration above. Both new offer types are available
as disabled presets; owners/admins review and enable them explicitly.

- **Buy 1 saree, get 1 free**: only stock with category Saree/Sari (including
  plural forms) qualifies, not a product merely named “saree”. The checkout
  **Choose saree from stock** picker lists available physical sarees at the
  selected FC/BR store, cheapest first, with prices and labels. Selecting a piece
  adds its registered barcode to the actual bill through normal scan validation.
  Add both chosen sarees, then apply the code. Every pair gives the cheapest
  saree free; four sarees give the two cheapest free. Remove a bill line and
  choose another to replace a selection. Nothing is silently sold or reserved
  before confirmation; checkout rechecks availability.
- **Buy 4, pay for 3** (also called **Buy 3, get 1**): mix readymade pieces and
  fabric products, cheapest free per four. Fabric qualifies only when its bill
  line is an **exact multiple of 2.5 m**: 2.5 m = one product, 5 m = two,
  each valued at 2.5 times the per-metre rate. A 3 m or 7.4 m line remains fully
  paid and contributes no eligible products; no rounding or partial units.
  Scanned roll/cut fabric and billed fabric on custom garments qualify.
  Root garment-fabric aggregates are not counted a second time, and stitching
  and add-on services never count as products. Eight eligible products give the
  two cheapest free.

Both offers retain the same dates, store/customer eligibility, savings caps and
manual-discount stacking rules. All selected sarees and full fabric metres are
deducted normally, including the free products. Printing and refunds use saved
net totals. No existing offers or historical sales are changed by this migration.

The Stock tab's number counts product entries, not remaining pieces. Individual
product quantities reflect current size stock; shared-product quantities in
Master Offline reflect available physical labels at the selected store. Historical
transfer quantities are not used to repopulate depleted stock.

Before repairing old data, run `scripts/audit-offline-sales.sql` against the
intended database and review its read-only results. A missing name alone is not
evidence that stock needs deducting. No automatic historical repair is performed.

`npm test` runs isolated PostgreSQL regressions including multi-piece sales,
stored item names, payments, retries, rollback, cancellation and partial rolls.
It needs matching `initdb`, `pg_ctl`, `postgres`, and `psql` binaries on `PATH`.
On Homebrew installations with PostgreSQL 14:

```bash
PATH=/usr/local/opt/postgresql@14/bin:$PATH npm test
```

### Offline stock insights (admin)

Admin-only **Stock insights** tab in the offline store (FC, BR or both). Logic lives in `src/lib/stock-insights.ts`; data comes from `/api/fc/stock-insights`.

- **Age** counts from the received date set in *Fix stock data*, otherwise the vendor invoice date, otherwise the date the item was added.
- **Statuses:** Not selling = no sale in `deadDays` (default 90); Slow = none in half that; Best seller = top 20% by sales rate among items still in stock; Selling = sold within half of `deadDays`; New = never sold and younger than half of `deadDays`.
- **Selling well** lists best sellers, steady sellers, sold-out sellers, new unsold stock and everything sold in 90 days.
- **By product type** groups stock into families (Fabric, Suit & kurta sets, Kurta pieces, Sarees, Dupattas, Ready-made, Jewellery & accessories) using `classifyProduct`. Ready-mades saved as Other/Outfit/Top/Dress are recognised from garment words in the name. Each family breaks down by cut for ready-mades (halter, racerback…) or by print/fabric read from the name (Ajrakh, Malai cotton…). “% sold” = 90-day sales ÷ (90-day sales + stock on hand).
- **Order now** suggests repeat sellers (2+ pieces or 5+ m in 90 days, or a reorder level is set) that will run out within delivery time + safety buffer, ordering enough for `coverWeeks`. Fabric is rounded up to 2.5 m.
- **Move FC ↔ BR** lists unsold items that sell in the other store.
- **Bought together** pairs bills from the same visit (linked stitching bills or the same customer on the same day) and keeps pairs seen at least `minPairCount` times.
- **Old-stock discounts:** age steps (default 91/181/365 days → 10/20/30%), optionally different per item type, never below cost + `minMarginPercent`. At checkout staff see a one-tap “Give old-stock discount” button. It applies a manual discount with the reason “Old stock: …”, so the normal staff limits are enforced by the database. Items without a cost price get no discount.
- **Checkout hints** (`?hints=1`) contain no costs. Rules are saved in `offline_prices` row `stock-insights` and suggestion counters in `stock-insights-stats`.
- **Weekly summary** can be copied or sent on WhatsApp.
- **Barcode scan panel** (`?scan=<id>`, `ScanStockInsight.tsx`): a short summary (status, days in store, last sold, sold in 90 days, left) and the old-stock discount are always shown; suggestions, similar items, the other store and admin buying details are closed sections that open on tap. Admins can switch **Admin view / Staff view** on the scan screen to preview exactly what staff see (display only; permissions are unchanged). Everyone sees status, age, last sold, sales, discount allowance, bought-together items, similar items (customer's size first) and stock at the other store. Admins also see purchase & margin, money tied up, sales per month, days of cover, reorder and transfer advice, plus **Fix data for this item** (cost, received date, category, reorder level). Category changes use the shared product-type list and are refused for fabric (metres) and for items in a product group (change the group instead).

### Master Offline team (staff and manager)

Run `supabase/migrations/20261030010000_master_offline_team.sql` before using
team accounts. It also stops the public from reading `app_users` PINs, so change
any existing PINs after running it.

The single admin creates accounts in **Master Offline → Team**. Each account has
its own username and password, and passwords are stored as scrypt hashes.
Switching off an account, changing its role or store, or resetting its password
signs that person out.

| Role | Store | Can do | Cannot do |
| --- | --- | --- | --- |
| Admin (one) | All | Everything, including cancelling orders, finance, prices, vendors, Team | — |
| Manager (one) | BR + Readymades | Sell, stitching, measurements, approve BR staff stock, record shift cash, discounts up to the lower of 25% or ₹2000 | See costs, profit, expenses, finance or prices; cancel orders; create new Readymade products; move online units by barcode |
| Staff | BR, FC, or FC + BR (switches in the header) | Sell, stitching, measurements, request stock, record shift cash; discounts up to the manager limit | See money, cancel, approve stock, change store |

A staff account set to **FC + BR** gets a store switcher in the Master Offline
header. It stays a staff account with the same limits. Its BR stock goes to the
manager or admin for approval, and its FC stock goes to the admin. Run
`supabase/migrations/20261030030000_team_staff_both_stores.sql` before choosing
this option.

Staff add Master Offline stock without selecting a vendor, purchase invoice or
purchase cost. Only an admin can link invoices and enter costs, using **Link
existing stock to a purchase invoice** after approval. FC + BR staff receive
into the selected FC or BR store, never a destination called "both".
The manager's BR and Readymade stock also needs no vendor or invoice. Both BR and
Readymade manager additions wait for admin approval; neither permits the manager
to enter purchase costs or approve their own additions.
Staff stock waits in **Approvals** and is only received after a decision. The manager
approves BR staff stock. The admin approves FC staff stock and the manager's
Readymade stock. Rejecting a request needs a reason, and labels print after
approval. Each shift's cash count is recorded under **Shift cash**.

Admins can choose **Edit & approve** to correct the product, quantity/sizes,
reference, invoice and cost before a receipt creates stock and labels. The
destination and operation ID cannot change. The submitted receipt is retained
in the approval result; failed receipts remain pending with their corrections.
Managers retain their existing approve/reject rights, without editing costs.
Admin approval cards and the **Edit & approve** form show the product's saved
stock photo, with click-to-enlarge. Changing the selected product updates the
preview; missing photos are marked unavailable. Images use the existing
authenticated stock-photo endpoint for the request's FC, BR or Online location.
Approval decisions update the affected row after the server confirms the save,
then reconcile the list and stock in the background without replacing the page
with a loading screen. Failed decisions keep the request available to retry;
background read failures are shown without clearing the remaining requests.
New team-created branch catalogue items are marked as stock-approval drafts.
Rejected, empty drafts that have never been approved or received are excluded
from Stock, Out of stock and checkout stock lists. Their photos and approval
history remain available. Existing catalogue items, approved items and any item
with physical-unit history remain visible, including when genuinely sold out.

The BR manager uses the same Readymade Tailor Floor **Tasks** and **Live** layouts
as the admin, including the Live grid/carousel views. Admin-only task editing,
rates, priority reordering and financial tabs stay hidden. The manager can start
selected work for a tailor and **Mark Received** for an in-progress independent
production batch, recording actual fabric and size outcomes. Receipt confirmation
uses the existing revision/idempotency checks and deducts fabric only; it does not
approve task QC, add finished stock, change rates or grant production planning.
Production costs are omitted from the manager's API responses.

Staff and managers do not have the standalone Customers/search workspace or
the Discounts, Prices and Finance tabs. Customer lookup within billing remains
available. Saved-order cards, details and Home reminders hide order amounts,
paid/balance figures and bill reprinting; drawing copies receive no financial
figures. Stock hides aggregate purchase/selling valuations while retaining
quantities and individual selling prices needed for billing. New billing and
recording a payment remain available; administrator views are unchanged.

Store lists refresh on realtime events, return to a visible tab, and a
visible-only one-minute fallback with failure backoff. **Refresh store data**
forces a fresh read. Open order details also refresh without overwriting
unsaved work; when necessary, **Load latest order** asks before discarding it.

For Android Chrome barcode camera failures, **Scan with phone camera photo**
uses native image capture and decodes the barcode on-device through the same
stock lookup flow. No photo is uploaded. Site permission does not override
Android's Chrome app permission or the system-wide Camera access switch.

To explicitly link an old staff login to an existing team account, apply
`supabase/migrations/20261117000000_link_staff_team_login.sql`, then set that
staff row's `app_users.team_member_id` to the verified team member ID. Never
infer account links from matching names. Both the old login name and team
username then use the same team password and permissions; the old PIN is not
accepted. Existing legacy staff sessions must sign in again.

Money is currently hidden in the interface only. A later phase will put the
financial tables behind server APIs and RLS.

First, run the development server:

```bash
npm run dev
# or
yarn dev
# or
pnpm dev
# or
bun dev
```

Open [http://localhost:3000](http://localhost:3000) with your browser to see the result.

You can start editing the page by modifying `app/page.tsx`. The page auto-updates as you edit the file.

The standard interface uses the device's system sans-serif font (San Francisco on
Apple devices), with platform fallbacks. Receipts, labels and identifiers retain
their specialized formatting.

## Learn More

To learn more about Next.js, take a look at the following resources:

- [Next.js Documentation](https://nextjs.org/docs) - learn about Next.js features and API.
- [Learn Next.js](https://nextjs.org/learn) - an interactive Next.js tutorial.

You can check out [the Next.js GitHub repository](https://github.com/vercel/next.js) - your feedback and contributions are welcome!

## Deploy on Vercel

The easiest way to deploy your Next.js app is to use the [Vercel Platform](https://vercel.com/new?utm_medium=default-template&filter=next.js&utm_source=create-next-app&utm_campaign=create-next-app-readme) from the creators of Next.js.

Check out our [Next.js deployment documentation](https://nextjs.org/docs/app/building-your-application/deploying) for more details.
