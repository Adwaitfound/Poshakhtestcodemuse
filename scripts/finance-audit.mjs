import fs from 'fs'
import path from 'path'

const envPath = path.join(process.cwd(), '.env.local')
if (!fs.existsSync(envPath)) {
  throw new Error('.env.local not found in project root')
}
const env = fs.readFileSync(envPath, 'utf8').split(/\n+/).reduce((acc, line) => {
  const m = line.match(/^([^=#]+)=(.*)$/)
  if (m) acc[m[1].trim()] = m[2].trim()
  return acc
}, {})

const SUPABASE_URL = env.NEXT_PUBLIC_SUPABASE_URL
const SERVICE_KEY = env.SUPABASE_SERVICE_ROLE_KEY
if (!SUPABASE_URL || !SERVICE_KEY) {
  throw new Error('Missing NEXT_PUBLIC_SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY in .env.local')
}

const headers = {
  apikey: SERVICE_KEY,
  Authorization: `Bearer ${SERVICE_KEY}`,
  'Content-Type': 'application/json',
}

const queries = {
  credits: 'bank_transactions?select=id,txn_date,particulars,debit,credit,category,subcategory,is_revenue,is_owner_capital&credit=gt.0&category=is.null&is_owner_capital=eq.false&debit=eq.0&limit=10000',
  debits: 'bank_transactions?select=id,txn_date,particulars,debit,credit,category,subcategory,is_revenue,is_owner_capital&debit=gt.0&category=is.null&is_owner_capital=eq.false&credit=eq.0&limit=10000',
}

async function fetchJson(path, options = {}) {
  const res = await fetch(`${SUPABASE_URL}/rest/v1/${path}`, { headers, ...options })
  const text = await res.text()
  if (!res.ok) throw new Error(`HTTP ${res.status}: ${text}`)
  try { return text ? JSON.parse(text) : null } catch { return text }
}

async function main() {
  console.log('Inspecting uncategorized finance transactions...')
  const credits = await fetchJson(queries.credits)
  const debits = await fetchJson(queries.debits)
  console.log(`uncategorized credits: ${Array.isArray(credits) ? credits.length : 0}`)
  console.log(`uncategorized debits: ${Array.isArray(debits) ? debits.length : 0}`)
  if (Array.isArray(credits) && credits.length) {
    console.log('\nSample credit rows:')
    credits.slice(0, 10).forEach(r => console.log(`${r.txn_date} | ${r.credit} | ${r.particulars}`))
  }
  if (Array.isArray(debits) && debits.length) {
    console.log('\nSample debit rows:')
    debits.slice(0, 10).forEach(r => console.log(`${r.txn_date} | ${r.debit} | ${r.particulars}`))
  }

  if (process.argv.includes('--patch')) {
    console.log('\nPatching generic uncategorized rows to fallback categories...')
    const revenuePatch = await fetchJson(
      'bank_transactions?credit=gt.0&category=is.null&is_owner_capital=eq.false&debit=eq.0&or=(particulars.ilike.%25UPI/CR%25,particulars.ilike.%25IMPS%25,particulars.ilike.%25NEFT%25,particulars.ilike.%25RTGS%25,particulars.ilike.%25ACH%25)',
      { method: 'PATCH', body: JSON.stringify({ category: 'Revenue', subcategory: 'Uncategorized', is_revenue: true }) }
    )
    const expensePatch = await fetchJson(
      'bank_transactions?debit=gt.0&category=is.null&is_owner_capital=eq.false&credit=eq.0&or=(particulars.ilike.%25UPI/DR%25,particulars.ilike.%25IMPS%25,particulars.ilike.%25NEFT%25,particulars.ilike.%25RTGS%25,particulars.ilike.%25ACH%25)',
      { method: 'PATCH', body: JSON.stringify({ category: 'Expense', subcategory: 'Uncategorized', is_revenue: false }) }
    )
    console.log('Revenue patch result:', Array.isArray(revenuePatch) ? revenuePatch.length : revenuePatch)
    console.log('Expense patch result:', Array.isArray(expensePatch) ? expensePatch.length : expensePatch)
  }
}

main().catch(err => {
  console.error(err)
  process.exit(1)
})
