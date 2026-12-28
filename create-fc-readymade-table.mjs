const SUPABASE_URL = 'https://rhlwcjfryuivtlbrgnae.supabase.co'
const SERVICE_KEY = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InJobHdjamZyeXVpdnRsYnJnbmFlIiwicm9sZSI6InNlcnZpY2Vfcm9sZSIsImlhdCI6MTc3NTA1ODExNSwiZXhwIjoyMDkwNjM0MTE1fQ.6FNccss-4wFKR2v5hlndTi0uBXvmLpa2vvGTKFHC1eY'

const SQL = [
  'CREATE TABLE IF NOT EXISTS fc_readymade_stock (',
  '  id uuid DEFAULT gen_random_uuid() PRIMARY KEY,',
  '  item_name text NOT NULL,',
  "  category text DEFAULT 'Other',",
  '  quantity integer DEFAULT 0,',
  '  selling_price numeric DEFAULT 0,',
  '  cost_price numeric DEFAULT 0,',
  '  created_at timestamptz DEFAULT now(),',
  '  updated_at timestamptz DEFAULT now()',
  ');',
  'ALTER TABLE fc_readymade_stock ENABLE ROW LEVEL SECURITY;',
  'CREATE POLICY "allow_all_fc_readymade" ON fc_readymade_stock FOR ALL USING (true) WITH CHECK (true);',
].join('\n')

const res = await fetch(`${SUPABASE_URL}/rest/v1/rpc/exec_sql`, {
  method: 'POST',
  headers: {
    'Content-Type': 'application/json',
    apikey: SERVICE_KEY,
    Authorization: `Bearer ${SERVICE_KEY}`,
  },
  body: JSON.stringify({ query: SQL }),
})

if (res.ok) {
  console.log('✅ fc_readymade_stock table created!')
} else {
  const err = await res.text()
  console.log('⚠️  Could not run SQL automatically (' + err + ')')
  console.log('\nRun this SQL in Supabase SQL Editor:')
  console.log('https://supabase.com/dashboard/project/rhlwcjfryuivtlbrgnae/sql/new\n')
  console.log(SQL)
}
