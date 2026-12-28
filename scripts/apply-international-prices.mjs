import { readFileSync } from 'node:fs'
import { tailorManagementQuery } from './tailor-supabase-management.mjs'
const sql = readFileSync(new URL('../supabase/migrations/20261209000000_international_prices.sql', import.meta.url), 'utf8')
await tailorManagementQuery(sql)
const rates = (await (await fetch('https://open.er-api.com/v6/latest/GBP')).json()).rates
const q = async query => (await (await fetch('https://row.poshakhfabrics.com/api/2026-04/graphql.json', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ query }) })).json()).data
const products = []; let after = null
for (;;) {
  const d = await q(`{ products(first:100${after ? `, after:"${after}"` : ''}){ nodes { handle variants(first:50){nodes{price{amount} compareAtPrice{amount}}} } pageInfo{hasNextPage endCursor} } }`)
  products.push(...d.products.nodes); if (!d.products.pageInfo.hasNextPage) break; after = d.products.pageInfo.endCursor
}
const round = value => Math.max(0.99, Math.ceil(value) - 0.01)
const rows = []
for (const p of products) {
  if (!/^[a-z0-9][a-z0-9-]*$/.test(p.handle) || /test|donot/.test(p.handle)) continue
  const v = p.variants.nodes.reduce((a, b) => Number(a.price.amount) <= Number(b.price.amount) ? a : b)
  for (const cur of ['USD', 'AUD']) {
    const price = round(Number(v.price.amount) * rates[cur])
    const cmp = v.compareAtPrice && Number(v.compareAtPrice.amount) > Number(v.price.amount) ? round(Number(v.compareAtPrice.amount) * rates[cur]) : null
    rows.push(`('${cur}', '${p.handle}', ${price}, ${cmp && cmp > price ? cmp : 'NULL'})`)
  }
}
await tailorManagementQuery(`INSERT INTO international_prices (currency, handle, price, compare_at) VALUES ${rows.join(',')} ON CONFLICT (currency, handle) DO NOTHING`)
await tailorManagementQuery(`INSERT INTO international_shipping (currency, flat_rate, free_above, delivery_days) VALUES ('USD', 19, 150, '7-12 business days via ShipGlobal'), ('AUD', 29, 220, '7-12 business days via ShipGlobal') ON CONFLICT (currency) DO NOTHING`)
console.log('rates', rates.USD, rates.AUD, 'rows', rows.length)
console.log(JSON.stringify(await tailorManagementQuery(`select currency, count(*), min(price), max(price) from international_prices group by 1`)))
console.log(JSON.stringify(await tailorManagementQuery(`select * from international_shipping`)))
