import { createRequire } from 'node:module'
import { readFileSync } from 'node:fs'
import { createClient } from '@supabase/supabase-js'
import ts from 'typescript'

const apply = process.argv.includes('--apply')
if (process.argv.slice(2).some(argument => argument !== '--apply')) throw new Error('Usage: node scripts/warm-catalogue-photos.mjs [--apply]')
const url = process.env.NEXT_PUBLIC_SUPABASE_URL?.trim()
const key = process.env.SUPABASE_SERVICE_ROLE_KEY?.trim()
if (!url || !key) throw new Error('Load NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY from your local environment')
if (apply && process.env.CATALOGUE_PHOTO_STORAGE_ENABLED !== 'true') throw new Error('Install the private photo migration and enable CATALOGUE_PHOTO_STORAGE_ENABLED first')
const admin = createClient(url, key, { auth: { persistSession: false } })
const require = createRequire(import.meta.url)
const module = { exports: {} }
const compiled = ts.transpileModule(readFileSync(new URL('../src/lib/catalogue-photo-storage.ts', import.meta.url), 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
}).outputText
new Function('require', 'module', 'exports', compiled)(require, module, module.exports)
const { cacheCataloguePhoto } = module.exports
let eligible = 0, cached = 0
for (const scope of ['online', 'fc', 'br']) {
  for (let offset = 0; ; offset += 100) {
    let query = scope === 'online'
      ? admin.from('fabrics').select('id,imageUrl')
      : admin.from('fc_fabrics').select('id,imageUrl:data->>imageUrl').eq('store_id', scope)
    const { data, error } = await query.order('id').range(offset, offset + 99)
    if (error) throw new Error(`Could not read ${scope} catalogue photos: ${error.message}`)
    for (const row of data || []) {
      if (!/^data:image\/(?:jpeg|png|webp);base64,/.test(row.imageUrl || '')) continue
      eligible++
      if (apply && await cacheCataloguePhoto(admin, scope, row.id, row.imageUrl)) cached++
    }
    if (!data || data.length < 100) break
  }
}
console.log(apply ? `Private catalogue copies registered: ${cached}/${eligible}. Original photos and stock are unchanged.` : `Dry run: ${eligible} inline catalogue photos found. No writes performed. Use --apply after installing the migration.`)
