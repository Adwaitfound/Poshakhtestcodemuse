import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { runInNewContext } from 'node:vm'
import test from 'node:test'

const require = createRequire(import.meta.url)
const ts = require('typescript')
const source = readFileSync(new URL('../../src/lib/utils.ts', import.meta.url), 'utf8')
const javascript = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
}).outputText
const module = { exports: {} }
runInNewContext(javascript, { exports: module.exports, module })
const { imgUrl } = module.exports

test('imgUrl leaves compressed Storage objects on their original URL', () => {
  const url = 'https://example.supabase.co/storage/v1/object/public/images/item.webp'

  assert.equal(imgUrl(url), url)
})

test('imgUrl preserves external URLs and returns an empty string for missing URLs', () => {
  const externalUrl = 'https://cdn.example.com/item.webp'

  assert.equal(imgUrl(externalUrl), externalUrl)
  assert.equal(imgUrl(null), '')
})
