import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { test } from 'node:test'
import ts from 'typescript'

const require = createRequire(import.meta.url)
const module = { exports: {} }
const compiled = ts.transpileModule(readFileSync('src/lib/offline-order-media.ts', 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, esModuleInterop: true },
}).outputText
new Function('require', 'module', 'exports', compiled)(require, module, module.exports)
const { offlineOrderMediaId, storeOfflineOrderMedia } = module.exports

function storageFixture() {
  const uploads = []
  const registrations = []
  const admin = {
    storage: {
      from(bucket) {
        assert.equal(bucket, 'offline-order-media')
        return {
          async upload(path, bytes, options) {
            uploads.push({ path, bytes, options })
            return { error: null }
          },
        }
      },
    },
    from(table) {
      assert.equal(table, 'offline_order_media_assets')
      return {
        upsert(row, options) {
          registrations.push({ row, options })
          return {
            select() {
              return {
                async single() {
                  return { data: { id: '01234567-89ab-cdef-0123-456789abcdef' }, error: null }
                },
              }
            },
          }
        },
      }
    },
  }
  return { admin, uploads, registrations }
}

test('stores repeated inline order photos once and replaces them with stable authenticated URLs', async () => {
  const { admin, uploads, registrations } = storageFixture()
  const photo = 'data:image/jpeg;base64,aGVsbG8='
  const result = await storeOfflineOrderMedia(admin, 'order-123', {
    qcImages: [photo, photo],
    garments: [{ measurementPhotos: [photo] }],
    note: 'no photo',
  })
  const url = '/api/fc/order-media/01234567-89ab-cdef-0123-456789abcdef'
  assert.deepEqual(result, {
    qcImages: [url, url],
    garments: [{ measurementPhotos: [url] }],
    note: 'no photo',
  })
  assert.equal(uploads.length, 1)
  assert.equal(registrations.length, 1)
  assert.equal(uploads[0].path, `images/${createHash('sha256').update('hello').digest('hex')}.jpg`)
  assert.equal(uploads[0].options.upsert, true)
  assert.equal(registrations[0].options.onConflict, 'order_id,sha256')
  assert.equal(offlineOrderMediaId(url), '01234567-89ab-cdef-0123-456789abcdef')
  assert.equal(offlineOrderMediaId('/api/fc/order-media/not-a-uuid'), null)
})

test('rejects unsupported, invalid and oversized inline photos instead of saving them in JSON', async () => {
  const { admin, uploads } = storageFixture()
  await assert.rejects(() => storeOfflineOrderMedia(admin, 'order-123', 'data:image/svg+xml;base64,PHN2Zz4='), /Only JPEG, PNG or WebP/)
  await assert.rejects(() => storeOfflineOrderMedia(admin, 'order-123', 'data:image/jpeg;base64,a==='), /not valid base64/)
  const oversized = `data:image/jpeg;base64,${Buffer.alloc(10 * 1024 * 1024 + 1).toString('base64')}`
  await assert.rejects(() => storeOfflineOrderMedia(admin, 'order-123', oversized), /10 MB or smaller/)
  assert.equal(uploads.length, 0)
})

test('leaves already stored references and ordinary text unchanged', async () => {
  const { admin, uploads } = storageFixture()
  const url = '/api/fc/order-media/01234567-89ab-cdef-0123-456789abcdef'
  assert.deepEqual(await storeOfflineOrderMedia(admin, 'order-123', { photo: url, note: 'fabric' }), {
    photo: url, note: 'fabric',
  })
  assert.equal(uploads.length, 0)
})
