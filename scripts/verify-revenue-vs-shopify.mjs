// Verify total revenue/orders in our DB vs Shopify Admin API.
// Usage: node scripts/verify-revenue-vs-shopify.mjs [since-ISO-date]
// Default since = 2024-01-01.

import { createClient } from '@supabase/supabase-js'
import { readFileSync, existsSync } from 'fs'
for (const f of ['.env.local', '.env.vercel.tmp']) {
  if (!existsSync(f)) continue
  readFileSync(f, 'utf8').split('\n').forEach(l => {
    const m = l.match(/^([A-Z0-9_]+)=(.*)$/)
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2].replace(/^"|"$/g, '').replace(/\\n/g, '').trim()
  })
}

const SHOP = process.env.SHOPIFY_SHOP
const CLIENT_ID = process.env.SHOPIFY_CLIENT_ID
const CLIENT_SECRET = process.env.SHOPIFY_CLIENT_SECRET
const API_VERSION = process.env.SHOPIFY_API_VERSION || '2026-04'
const since = process.argv[2] || '2024-01-01T00:00:00Z'

const tokRes = await fetch(`https://${SHOP}.myshopify.com/admin/oauth/access_token`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
  body: new URLSearchParams({ grant_type: 'client_credentials', client_id: CLIENT_ID, client_secret: CLIENT_SECRET }),
})
const tokText = await tokRes.text()
if (!tokRes.ok) { console.error('token failed', tokRes.status, tokText.slice(0,300)); process.exit(1) }
const { access_token } = JSON.parse(tokText)

const Q = `query($first:Int!,$after:String,$query:String!){
  orders(first:$first, after:$after, query:$query){
    pageInfo{ hasNextPage endCursor }
    nodes{ id name cancelledAt currentTotalPriceSet{ shopMoney{ amount } } }
  }
}`

async function gql(vars) {
  const r = await fetch(`https://${SHOP}.myshopify.com/admin/api/${API_VERSION}/graphql.json`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Shopify-Access-Token': access_token },
    body: JSON.stringify({ query: Q, variables: vars }),
  })
  return (await r.json()).data
}

let cursor = null, total = 0, revenue = 0, cancelled = 0
const queryFilter = `created_at:>=${since}`
for (let page = 0; page < 100; page++) {
  const data = await gql({ first: 250, after: cursor, query: queryFilter })
  const nodes = data.orders.nodes || []
  for (const n of nodes) {
    total++
    if (n.cancelledAt) { cancelled++; continue }
    revenue += parseFloat(n.currentTotalPriceSet?.shopMoney?.amount || '0')
  }
  if (!data.orders.pageInfo.hasNextPage) break
  cursor = data.orders.pageInfo.endCursor
}

console.log(`\nShopify (since ${since}):`)
console.log(`  total orders : ${total}`)
console.log(`  cancelled    : ${cancelled}`)
console.log(`  net orders   : ${total - cancelled}`)
console.log(`  net revenue  : ₹${Math.round(revenue).toLocaleString('en-IN')}`)

const sb = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY)
const { data: db } = await sb
  .from('production_orders')
  .select('orderNumber, sellingPrice, finalSellingPrice, orderTotal, status, platform, createdAt')
  .eq('platform', 'Shopify')
  .gte('createdAt', since)

let dbRev = 0, dbCancelled = 0
for (const r of db || []) {
  if ((r.status || '').toLowerCase().includes('cancel')) { dbCancelled++; continue }
  dbRev += parseFloat(String(r.finalSellingPrice || r.sellingPrice || r.orderTotal || 0))
}
console.log(`\nOur DB (platform=Shopify, createdAt >= ${since}):`)
console.log(`  total orders : ${db?.length || 0}`)
console.log(`  cancelled    : ${dbCancelled}`)
console.log(`  net orders   : ${(db?.length || 0) - dbCancelled}`)
console.log(`  net revenue  : ₹${Math.round(dbRev).toLocaleString('en-IN')}`)

const diffOrders = (total - cancelled) - ((db?.length || 0) - dbCancelled)
const diffRev = revenue - dbRev
console.log(`\nDifference:`)
console.log(`  orders : ${diffOrders > 0 ? '+' : ''}${diffOrders}  (shopify − db)`)
console.log(`  revenue: ₹${Math.round(diffRev).toLocaleString('en-IN')}`)
