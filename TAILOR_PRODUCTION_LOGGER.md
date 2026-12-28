# Tailor Production Logger System

**Archived:** the Readymade production logger and Tailor Floor are retired.
The historical design below is not an active workflow. See
[retirement instructions](./README.md#readymade-tailor-floor-retirement).

## Overview

Complete production logging system for Poshakh Online Readymade collection. Allows admins to assign fabric to tailors, tailors to log production with photos, and admins to approve/reject with automatic inventory deduction.

## System Architecture

### Database Schema

3 tables created via migration `migrations/create_tailor_production_tables.sql`:

- **tailor_work_assignments**: Admin-assigned fabric batches
  - `id` (UUID, PK)
  - `tailor_name`: Sajid or Rustom
  - `date_assigned`: When fabric assigned
  - `product_id`: Reference product for styling
  - `fabric_sku`: Which fabric
  - `fabric_quantity_assigned`: Units to produce from
  - `price_per_piece`: ₹250 (Sajid) or ₹220 (Rustom), overridable
  - `status`: "assigned" (awaiting work)

- **tailor_output_logs**: Production batch completion record
  - `id` (UUID, PK)
  - `assignment_id`: FK to work_assignments
  - `date_completed`: When work finished
  - `total_pieces`: Sum of all sizes produced
  - `status`: "draft" → "submitted" → "approved" or "rejected"
  - `total_cost`: total_pieces × price_per_piece
  - `created_at`: Auto-timestamp

- **tailor_output_items**: Individual outfit records
  - `id` (UUID, PK)
  - `log_id`: FK to output_logs
  - `size`: XS, S, M, L, XL, XXL
  - `quantity`: How many pieces of this size
  - `photo_url`: Reference to finished outfit photo (cloud storage)

### API Endpoints

#### 1. POST `/api/readymade/tailor/assign`

**Admin assigns fabric to tailor**

- Body:
  ```json
  {
    "tailor_name": "Sajid",
    "product_id": "uuid",
    "fabric_sku": "FAB-001",
    "fabric_quantity_assigned": 5.5,
    "price_per_piece": 250
  }
  ```
- Response: `{ assignment_id }`

#### 2. GET `/api/readymade/tailor/my-assignments`

**Tailor retrieves their assigned work**

- Query params:
  - `tailor_name` (optional): Filter by tailor
  - `status` (default: "assigned"): assigned | in-progress | completed
- Response:
  ```json
  {
    "assignments": [
      {
        "id": "uuid",
        "tailor_name": "Sajid",
        "fabric_sku": "FAB-001",
        "fabric_quantity_assigned": 5.5,
        "price_per_piece": 250,
        "date_assigned": "2024-01-15",
        "status": "assigned"
      }
    ]
  }
  ```

#### 3. POST `/api/readymade/tailor/log-output`

**Tailor logs production after completing work**

- Body:
  ```json
  {
    "assignment_id": "uuid",
    "date_completed": "2024-01-20",
    "total_pieces": 5,
    "items": [
      { "size": "M", "quantity": 2, "photo_url": "https://..." },
      { "size": "L", "quantity": 3, "photo_url": "https://..." }
    ]
  }
  ```
- Response: `{ log_id }`
- Status set to: "submitted" (awaiting admin approval)

#### 4. GET `/api/readymade/tailor/approval-queue`

**Admin retrieves pending production logs**

- Query params:
  - `status` (default: "submitted"): submitted | approved | rejected
- Response:
  ```json
  {
    "logs": [
      {
        "id": "uuid",
        "assignment": { ...assignment_details },
        "total_pieces": 5,
        "total_cost": 1250,
        "date_completed": "2024-01-20",
        "status": "submitted",
        "items": [...]
      }
    ]
  }
  ```

#### 5. PATCH `/api/readymade/tailor/log-output/{id}/approve`

**Admin approves production & deducts inventory**

- Critical Logic:
  1. Change log status → "approved"
  2. Fetch assignment with fabric_sku
  3. Query inventory table by SKU
  4. **Reduce inventory quantity by fabric_quantity_assigned**
- Response: `{ message: "Approved, inventory updated" }`

#### 6. PATCH `/api/readymade/tailor/log-output/{id}/reject`

**Admin rejects production (no inventory change)**

- Change log status → "rejected"
- Fabric remains in tailor's queue (can reassign)

### React Components

#### TailorProductionPage.tsx

Main container with 3 tabs:

- **"Assign Fabric"** (Admin): Form to assign production batches
- **"My Work"** (Tailor): View assigned work + log production
- **"Approval Queue"** (Admin): Review & approve/reject finished outfits

State:

- `activeTab`: Current view
- `refreshTrigger`: Manual refresh counter

#### AssignFabricSection.tsx

Admin assignment form:

- Tailor selector (Sajid/Rustom)
- Product picker with reference image
- Fabric SKU selector from inventory
- Quantity and price fields
- Form validation & submission to `/api/readymade/tailor/assign`
- Success/error messages

#### MyAssignments.tsx

Tailor work view:

- Fetches from GET `/api/readymade/tailor/my-assignments`
- Card grid display of assigned work
- Shows: fabric SKU, quantity, price per piece, date assigned, status
- "Log Production" button → opens LogProductionForm

#### LogProductionForm.tsx

Tailor logs completed production:

- Date completed picker
- Total pieces calculator
- Size breakdown table (XS-XXL)
- Quantity per size
- Photo URL field (for each size)
- Submit to `/api/readymade/tailor/log-output`
- Displays running total from size rows

#### ApprovalGallery.tsx

Admin approval dashboard:

- Tab filter: "SUBMITTED" | "APPROVED" | "REJECTED"
- Grid of OutfitTile components
- Refreshes based on filter selection

#### OutfitTile.tsx

Individual outfit display:

- Reference image placeholder
- Finished outfit photos (size breakdown)
- Details: Tailor name, total pieces, total cost, date
- Approve button → PATCH `/api/readymade/tailor/log-output/{id}/approve`
- Reject button → PATCH `/api/readymade/tailor/log-output/{id}/reject`
- Confirmation dialogs before approval/rejection
- Status badge

### Page Route

**`/readymade/tailor-production`**

- Renders TailorProductionPage component
- Accessible at: https://app.poshakhfabrics.com/readymade/tailor-production

## Workflow

### Admin Perspective

1. Navigate to `/readymade/tailor-production`
2. Click **"Assign Fabric"** tab
3. Select tailor (Sajid/Rustom)
4. Pick product (reference image shown)
5. Select fabric SKU and quantity
6. Set price per piece (defaults: Sajid 250, Rustom 220)
7. Click **"Assign Fabric"** → DB record created
8. Switch to **"Approval Queue"** tab to monitor production
9. When tailor submits production log, review in gallery
10. Click **"✓ Approve"** → Inventory reduced by fabric_quantity_assigned
11. Or click **"✕ Reject"** → Log marked rejected, fabric stays available

### Tailor Perspective

1. Navigate to `/readymade/tailor-production`
2. Click **"My Work"** tab
3. View assigned work cards
4. Click **"Log Production"** on assignment
5. Enter date completed and size breakdown
6. Add photo URLs for each outfit size
7. Click **"✓ Submit Production Log"**
8. Status changes to "submitted" → awaiting admin approval

## Key Features

✅ **Dual pricing support**: Sajid (₹250) vs Rustom (₹220) overridable per assignment
✅ **Fabric deduction on approval**: Inventory reduced when admin approves
✅ **Photo tracking**: One photo per outfit size
✅ **Size breakdown**: Track quantity by size (XS-XXL)
✅ **Admin approval gate**: Prevents unvalidated inventory changes
✅ **Status tracking**: assigned → submitted → approved/rejected
✅ **Reference images**: Product display for context during assignment
✅ **Tailor filtering**: View work by tailor or status
✅ **Auto-cost calculation**: total_cost = total_pieces × price_per_piece

## Deployment

- **Framework**: Next.js 14.2.35
- **Hosting**: Vercel (https://app.poshakhfabrics.com)
- **Database**: Supabase (PostgreSQL)
- **Styling**: Tailwind CSS (slate-900/sky-400/purple-600 theme)
- **Type Safety**: Full TypeScript

## Next Steps

### Phase 2 (Optional Enhancements)

1. **Photo upload UI**: Replace text input with file uploader (Supabase storage)
2. **Draft editing**: Allow tailor to edit/delete draft logs before submission
3. **Batch status history**: View all assignments for a tailor
4. **Inventory adjustment**: Manual inventory add/remove by admin
5. **Production trends**: Charts for tailor productivity (pieces/week)
6. **Integration with store**: "Add to Store" button after approval → creates finished goods inventory

### Phase 3 (Advanced)

1. **Quality scoring**: Admin rate outfit quality (1-5 stars)
2. **Tailor performance**: Incentive tracking (cost efficiency, quality)
3. **Bulk assignment**: CSV upload for multiple assignments
4. **Mobile app**: React Native for tailors to log work on-site
5. **Notification system**: Alert tailors when fabric assigned, admins when ready

## Files Created

### Database

- `migrations/create_tailor_production_tables.sql`

### API Routes

- `src/app/api/readymade/tailor/assign/route.ts`
- `src/app/api/readymade/tailor/my-assignments/route.ts`
- `src/app/api/readymade/tailor/log-output/route.ts`
- `src/app/api/readymade/tailor/approval-queue/route.ts`
- `src/app/api/readymade/tailor/log-output/[id]/approve/route.ts`
- `src/app/api/readymade/tailor/log-output/[id]/reject/route.ts`

### React Components

- `src/components/readymade/TailorProductionPage.tsx` (main container)
- `src/components/readymade/AssignFabricSection.tsx` (admin form)
- `src/components/readymade/MyAssignments.tsx` (tailor view)
- `src/components/readymade/LogProductionForm.tsx` (tailor production log)
- `src/components/readymade/ApprovalGallery.tsx` (admin dashboard)
- `src/components/readymade/OutfitTile.tsx` (outfit card)

### Page Route

- `src/app/readymade/tailor-production/page.tsx`

---

**Status**: ✅ Fully built and deployed to production
**Last Updated**: January 20, 2025
