-- ============================================================================
-- bank_transactions: line-by-line bank statement entries with categorization
-- ============================================================================
CREATE TABLE IF NOT EXISTS bank_transactions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  txn_date DATE NOT NULL,
  value_date DATE,
  particulars TEXT NOT NULL,
  reference TEXT,                       -- UTR / UPI ref / cheque no
  debit NUMERIC(14,2) DEFAULT 0,        -- money out
  credit NUMERIC(14,2) DEFAULT 0,       -- money in
  balance NUMERIC(14,2),                -- running balance (optional)
  account TEXT DEFAULT 'IDFC-10263717263',
  category TEXT,                        -- e.g. 'Marketing', 'Fabric', 'Stitching'
  subcategory TEXT,                     -- e.g. 'Meta Ads', 'Google Ads'
  is_revenue BOOLEAN DEFAULT FALSE,     -- TRUE for sales-platform credits
  is_owner_capital BOOLEAN DEFAULT FALSE,-- TRUE for owner injections
  notes TEXT,
  source TEXT DEFAULT 'manual',         -- 'manual' | 'idfc-import' | 'csv'
  imported_at TIMESTAMPTZ DEFAULT now(),
  created_at TIMESTAMPTZ DEFAULT now(),
  updated_at TIMESTAMPTZ DEFAULT now(),
  UNIQUE (account, txn_date, particulars, debit, credit)
);

ALTER TABLE bank_transactions DISABLE ROW LEVEL SECURITY;

CREATE INDEX IF NOT EXISTS idx_bank_txn_date ON bank_transactions(txn_date DESC);
CREATE INDEX IF NOT EXISTS idx_bank_txn_category ON bank_transactions(category);
CREATE INDEX IF NOT EXISTS idx_bank_txn_account ON bank_transactions(account);

-- ============================================================================
-- categorization_rules: regex → category mapping (auto-classify imports)
-- ============================================================================
CREATE TABLE IF NOT EXISTS bank_categorization_rules (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  pattern TEXT NOT NULL,                -- case-insensitive substring/regex
  category TEXT NOT NULL,
  subcategory TEXT,
  is_revenue BOOLEAN DEFAULT FALSE,
  is_owner_capital BOOLEAN DEFAULT FALSE,
  priority INT DEFAULT 100,             -- lower runs first
  created_at TIMESTAMPTZ DEFAULT now()
);

ALTER TABLE bank_categorization_rules DISABLE ROW LEVEL SECURITY;

-- Seed rules (matching the IDFC statement patterns)
INSERT INTO bank_categorization_rules (pattern, category, subcategory, is_revenue, is_owner_capital, priority) VALUES
  -- Revenue (incoming sales)
  ('EASEBUZZ',                    'Revenue', 'Easebuzz / Website',  TRUE,  FALSE, 10),
  ('Shiprocket COD',              'Revenue', 'Shiprocket COD',      TRUE,  FALSE, 10),
  ('SHIPROCKET COD',              'Revenue', 'Shiprocket COD',      TRUE,  FALSE, 10),
  ('RAZORPAY',                    'Revenue', 'Razorpay',            TRUE,  FALSE, 10),
  ('AMAZON SELLER SERVICE',       'Revenue', 'Amazon Payout',       TRUE,  FALSE, 10),
  ('AmazonSellerSer',             'Revenue', 'Amazon Payout',       TRUE,  FALSE, 10),
  ('Myntra',                      'Revenue', 'Myntra',             TRUE,  FALSE, 10),
  ('BLITZSCALE',                  'Revenue', 'Blitzscale',          TRUE,  FALSE, 20),
  ('BLUE DART',                   'Revenue', 'Bluedart Refund',     TRUE,  FALSE, 20),
  ('SHIPWAY TECHNOLOGY',          'Revenue', 'Shipway Refund',      TRUE,  FALSE, 20),
  ('ECOMMREFUND',                 'Revenue', 'Ecom Refund',         TRUE,  FALSE, 20),
  -- Owner capital
  ('Avni Rahul',                  'Owner Capital', 'Avni',          FALSE, TRUE,  5),
  ('Avni Rah',                    'Owner Capital', 'Avni',          FALSE, TRUE,  5),
  ('ADITYA M',                    'Owner Capital', 'Aditya',        FALSE, TRUE,  5),
  ('ABJ AUTO',                    'Owner Capital', 'ABJ Auto',      FALSE, TRUE,  5),
  -- Marketing
  ('faceboo',                     'Marketing', 'Meta Ads',          FALSE, FALSE, 30),
  ('FACEBOOK',                    'Marketing', 'Meta Ads',          FALSE, FALSE, 30),
  ('META',                        'Marketing', 'Meta Ads',          FALSE, FALSE, 30),
  ('WWW FACE',                    'Marketing', 'Meta Ads',          FALSE, FALSE, 30),
  ('Meta Ads',                    'Marketing', 'Meta Ads',          FALSE, FALSE, 30),
  ('GOOGLEADS',                   'Marketing', 'Google Ads',        FALSE, FALSE, 30),
  ('googlew',                     'Marketing', 'Google Ads',        FALSE, FALSE, 30),
  ('Google I',                    'Marketing', 'Google Ads',        FALSE, FALSE, 30),
  ('UNTHINKABLE',                 'Marketing', 'Roascraft Agency',  FALSE, FALSE, 25),
  ('Roascraft',                   'Marketing', 'Roascraft Agency',  FALSE, FALSE, 25),
  ('KWIKCHAT',                    'Marketing', 'Kwikchat',          FALSE, FALSE, 30),
  ('DCG TECH',                    'Marketing', 'DCG Tech',          FALSE, FALSE, 30),
  ('MR GROWT',                    'Marketing', 'Marketing Tools',   FALSE, FALSE, 30),
  ('d9creati',                    'Marketing', 'D9 Creative',       FALSE, FALSE, 30),
  ('BBM Vent',                    'Marketing', 'BBM',               FALSE, FALSE, 30),
  -- Fabric
  ('MUDDADA',                     'Fabric',    'Muddada',           FALSE, FALSE, 30),
  ('THE FABR',                    'Fabric',    'The Fabric',        FALSE, FALSE, 30),
  ('LIORA',                       'Fabric',    'Liora',             FALSE, FALSE, 30),
  ('GARVA',                       'Fabric',    'Garva Na',          FALSE, FALSE, 30),
  ('DEV GOTH',                    'Fabric',    'Dev Goth',          FALSE, FALSE, 30),
  ('VAISHNAV',                    'Fabric',    'Vaishnav',          FALSE, FALSE, 30),
  ('Shri Vai',                    'Fabric',    'Shri Vai',          FALSE, FALSE, 30),
  ('RadhaFa',                     'Fabric',    'Radha Fab',         FALSE, FALSE, 30),
  ('Radhafa',                     'Fabric',    'Radha Fab',         FALSE, FALSE, 30),
  ('RAHULKUM',                    'Fabric',    'Rahul Kumar',       FALSE, FALSE, 35),
  -- Stitching
  ('ROOSTAM',                     'Stitching', 'Roostam',           FALSE, FALSE, 30),
  ('AZIM',                        'Stitching', 'Azim',              FALSE, FALSE, 30),
  ('RUSTAM',                      'Stitching', 'Rustam',            FALSE, FALSE, 30),
  ('ranjitha',                    'Stitching', 'Ranjitha',          FALSE, FALSE, 30),
  -- Accessories / Trims
  ('HANDICRA',                    'Accessories', 'Handicra',        FALSE, FALSE, 30),
  ('SILVER S',                    'Accessories', 'Silver S Buttons',FALSE, FALSE, 30),
  ('TRIMURTI',                    'Accessories', 'Trimurti Tags',   FALSE, FALSE, 30),
  ('BENCHMAR',                    'Accessories', 'Benchmark Pkg',   FALSE, FALSE, 30),
  -- Logistics
  ('BIGFOOT',                     'Logistics', 'Bigfoot',           FALSE, FALSE, 30),
  ('SHIPWAY',                     'Logistics', 'Shipway',           FALSE, FALSE, 30),
  ('SHIPROCK',                    'Logistics', 'Shiprocket',        FALSE, FALSE, 35),
  ('Shiproc',                     'Logistics', 'Shiprocket',        FALSE, FALSE, 35),
  ('VRL LOGI',                    'Logistics', 'VRL Logistics',     FALSE, FALSE, 30),
  -- Platform fees
  ('Amazon I',                    'Platform Fees', 'Amazon Fees',   FALSE, FALSE, 30),
  ('Shopify',                     'Platform Fees', 'Shopify',       FALSE, FALSE, 30),
  ('GOKWIK',                      'Platform Fees', 'Gokwik',        FALSE, FALSE, 30),
  ('AFPL',                        'Platform Fees', 'Myntra Verify', FALSE, FALSE, 30),
  -- Owner draws
  ('ADWAIT V',                    'Owner Draw', 'Adwait V',         FALSE, FALSE, 20),
  -- Bank charges
  ('AMB_Charges',                 'Bank Charges', 'AMB',            FALSE, FALSE, 10),
  ('CGST on Charge',              'Bank Charges', 'GST',            FALSE, FALSE, 10),
  ('SGST on Charge',              'Bank Charges', 'GST',            FALSE, FALSE, 10),
  ('APIBANKING',                  'Bank Charges', 'API Verify',     FALSE, FALSE, 15),
  ('PENNYVERIFY',                 'Bank Charges', 'Penny Verify',   FALSE, FALSE, 15),
  ('UPI/DR',                      'Expense',      'Uncategorized', FALSE, FALSE, 100),
  ('IMPS/DR',                     'Expense',      'Uncategorized', FALSE, FALSE, 100),
  ('NEFT/DR',                     'Expense',      'Uncategorized', FALSE, FALSE, 100),
  ('RTGS/DR',                     'Expense',      'Uncategorized', FALSE, FALSE, 100),
  ('ACH/DR',                      'Expense',      'Uncategorized', FALSE, FALSE, 100),
  ('CASH WITHDRAWAL',             'Expense',      'Cash Withdrawal', FALSE, FALSE, 100),
  ('ATM WDL',                     'Expense',      'Cash Withdrawal', FALSE, FALSE, 100)
ON CONFLICT DO NOTHING;
