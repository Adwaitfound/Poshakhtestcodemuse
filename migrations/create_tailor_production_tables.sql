-- Create tailor_work_assignments table
CREATE TABLE IF NOT EXISTS tailor_work_assignments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tailor_name TEXT NOT NULL,
  date_assigned DATE NOT NULL,
  product_id UUID NOT NULL,
  fabric_sku TEXT NOT NULL,
  fabric_quantity_assigned DECIMAL(10, 2) NOT NULL,
  price_per_piece DECIMAL(10, 2) NOT NULL DEFAULT 250,
  work_type TEXT NOT NULL DEFAULT 'Both', -- Both, Cut, Stitch
  status TEXT NOT NULL DEFAULT 'assigned', -- assigned, in-progress, cancelled
  created_at TIMESTAMP DEFAULT now(),
  updated_at TIMESTAMP DEFAULT now()
);

-- Create tailor_output_logs table
CREATE TABLE IF NOT EXISTS tailor_output_logs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  assignment_id UUID NOT NULL REFERENCES tailor_work_assignments(id) ON DELETE CASCADE,
  date_completed DATE NOT NULL,
  total_pieces INT NOT NULL,
  status TEXT NOT NULL DEFAULT 'draft', -- draft, submitted, approved, rejected
  total_cost DECIMAL(10, 2) NOT NULL,
  work_type TEXT NOT NULL DEFAULT 'Both',
  inventory_updated_at TIMESTAMP,
  created_at TIMESTAMP DEFAULT now(),
  updated_at TIMESTAMP DEFAULT now()
);

-- Create tailor_output_items table
CREATE TABLE IF NOT EXISTS tailor_output_items (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  log_id UUID NOT NULL REFERENCES tailor_output_logs(id) ON DELETE CASCADE,
  size TEXT NOT NULL,
  quantity INT NOT NULL,
  photo_url TEXT,
  created_at TIMESTAMP DEFAULT now()
);

-- Create indexes for performance
CREATE INDEX IF NOT EXISTS idx_tailor_assignments_tailor_name ON tailor_work_assignments(tailor_name);
CREATE INDEX IF NOT EXISTS idx_tailor_assignments_status ON tailor_work_assignments(status);
CREATE INDEX IF NOT EXISTS idx_tailor_output_logs_assignment_id ON tailor_output_logs(assignment_id);
CREATE INDEX IF NOT EXISTS idx_tailor_output_logs_status ON tailor_output_logs(status);
CREATE INDEX IF NOT EXISTS idx_tailor_output_items_log_id ON tailor_output_items(log_id);

ALTER TABLE tailor_work_assignments
  ADD COLUMN IF NOT EXISTS work_type TEXT NOT NULL DEFAULT 'Both';

ALTER TABLE tailor_output_logs
  ADD COLUMN IF NOT EXISTS work_type TEXT NOT NULL DEFAULT 'Both',
  ADD COLUMN IF NOT EXISTS inventory_updated_at TIMESTAMP;

CREATE TABLE IF NOT EXISTS tailor_priority_tasks (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  product_id UUID NOT NULL,
  product_name TEXT,
  size TEXT NOT NULL,
  quantity INT NOT NULL CHECK (quantity > 0),
  work_type TEXT NOT NULL DEFAULT 'Both',
  platform TEXT NOT NULL DEFAULT 'Shopify / Website',
  assignee TEXT NOT NULL DEFAULT 'Any',
  priority TEXT NOT NULL DEFAULT '3',
  order_number TEXT,
  piece_rate DECIMAL(10, 2) NOT NULL DEFAULT 250,
  status TEXT NOT NULL DEFAULT 'pending',
  created_by TEXT,
  started_by TEXT,
  started_at TIMESTAMP,
  created_at TIMESTAMP DEFAULT now(),
  updated_at TIMESTAMP DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_tailor_priority_tasks_status ON tailor_priority_tasks(status);
CREATE INDEX IF NOT EXISTS idx_tailor_priority_tasks_assignee ON tailor_priority_tasks(assignee);
