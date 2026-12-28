CREATE TABLE IF NOT EXISTS vendor_orders (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "vendorId" TEXT,
  "vendorName" TEXT,
  "fabricName" TEXT,
  "fabricId" TEXT,
  "quantityMeters" NUMERIC,
  "costPerMeter" NUMERIC,
  "totalCost" NUMERIC,
  status TEXT DEFAULT 'Placed',
  "etaDate" TEXT,
  "etaDays" INTEGER,
  "reminderDate" TEXT,
  notes TEXT,
  "placedAt" TIMESTAMPTZ,
  "createdBy" TEXT,
  "stockUpdated" BOOLEAN DEFAULT false,
  "receivedAt" TIMESTAMPTZ,
  "cancelledAt" TIMESTAMPTZ,
  "updatedAt" TIMESTAMPTZ,
  created_at TIMESTAMPTZ DEFAULT now()
);
ALTER TABLE vendor_orders DISABLE ROW LEVEL SECURITY;
