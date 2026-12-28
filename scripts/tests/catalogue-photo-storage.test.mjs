import { test, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import ts from 'typescript'
import { appModule } from './app-module.mjs'

const require = createRequire(import.meta.url)
function load(path, overrides = {}) {
  const module = { exports: {} }
  const compiled = ts.transpileModule(readFileSync(path, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, jsx: ts.JsxEmit.ReactJSX } }).outputText
  new Function('require', 'module', 'exports', compiled)(name => overrides[name] || appModule(name) || require(name), module, module.exports)
  return module.exports
}
const photos = load('src/lib/catalogue-photo-storage.ts')
const previous = process.env.CATALOGUE_PHOTO_STORAGE_ENABLED
afterEach(() => {
  if (previous === undefined) delete process.env.CATALOGUE_PHOTO_STORAGE_ENABLED
  else process.env.CATALOGUE_PHOTO_STORAGE_ENABLED = previous
})
const sourceImage = 'data:image/png;base64,aGVsbG8='
function fakeAdmin({ assets = [], uploadError = null, registered = true, rpcError = null, signError = null, type = 'outfit' } = {}) {
  const calls = []
  const admin = {
    calls,
    from(table) {
      calls.push(['from', table])
      const query = {
        select: () => query, eq: () => query, in: () => query, order: () => query,
        range: async () => ({ data: assets, error: null }),
        maybeSingle: async () => ({ data: { type, imageUrl: sourceImage }, error: null }),
      }
      return query
    },
    storage: { from(bucket) {
      assert.equal(bucket, 'catalogue-photos')
      return {
        upload: async (path, bytes, options) => { calls.push(['upload', path, bytes.toString(), options]); return { error: uploadError } },
        createSignedUrl: async (path, ttl) => { calls.push(['sign', path, ttl]); return { data: { signedUrl: `https://storage.example/${path}?token=private` }, error: signError } },
        createSignedUrls: async (paths, ttl) => { calls.push(['batch', paths, ttl]); return { data: paths.map(path => ({ signedUrl: `https://storage.example/${path}?token=private` })), error: signError } },
      }
    } },
    rpc: async (name, args) => { calls.push(['rpc', name, args]); return { data: registered, error: rpcError } },
  }
  return admin
}

test('private photo rollout is disabled by default and never touches storage before enablement', async () => {
  delete process.env.CATALOGUE_PHOTO_STORAGE_ENABLED
  assert.deepEqual(await photos.cataloguePhotoLinks({}, 'fc'), {})
  assert.equal(await photos.cacheCataloguePhoto({}, 'fc', 'p', sourceImage), null)
})
test('private photo copies are content-addressed, immutable and registered against the exact source', async () => {
  process.env.CATALOGUE_PHOTO_STORAGE_ENABLED = 'true'
  const admin = fakeAdmin()
  const link = await photos.cacheCataloguePhoto(admin, 'fc', 'product', sourceImage)
  assert.match(link, /^https:\/\/storage.example\/fc\/[0-9a-f]{64}\.png\?token=private$/)
  const upload = admin.calls.find(call => call[0] === 'upload')
  assert.equal(upload[2], 'hello')
  assert.deepEqual(upload[3], { contentType: 'image/png', cacheControl: '3600', upsert: false })
  const registration = admin.calls.find(call => call[0] === 'rpc')
  assert.equal(registration[1], 'register_catalogue_photo_asset')
  assert.equal(registration[2].p_source_image, sourceImage)
  assert.equal(registration[2].p_object_path, upload[1])
  assert.equal(admin.calls.find(call => call[0] === 'sign')[2], 3600)
  // Remote photos are never fetched; unsupported legacy formats remain on the old path.
  assert.equal(await photos.cacheCataloguePhoto({}, 'fc', 'p', 'https://remote.example/photo.png'), null)
  assert.equal(await photos.cacheCataloguePhoto({}, 'fc', 'p', 'data:image/svg+xml;base64,aGVsbG8='), null)
})
test('retries reuse an existing object but real upload, registration, race and signing errors are explicit', async () => {
  process.env.CATALOGUE_PHOTO_STORAGE_ENABLED = 'true'
  assert.ok(await photos.cacheCataloguePhoto(fakeAdmin({ uploadError: { statusCode: '409' } }), 'br', 'p', sourceImage))
  for (const options of [
    { uploadError: { statusCode: '403', message: 'denied' } },
    { rpcError: { message: 'migration missing' } }, { registered: false }, { signError: { message: 'denied' } },
  ]) await assert.rejects(photos.cacheCataloguePhoto(fakeAdmin(options), 'br', 'p', sourceImage))
})
test('a catalogue batches signed links instead of invoking one function per stored image', async () => {
  process.env.CATALOGUE_PHOTO_STORAGE_ENABLED = 'true'
  const assets = Array.from({ length: 205 }, (_, i) => ({ product_id: String(i), object_path: `fc/${i}.png` }))
  const admin = fakeAdmin({ assets })
  const links = await photos.cataloguePhotoLinks(admin, 'fc')
  assert.equal(Object.keys(links).length, 205)
  assert.equal(admin.calls.filter(call => call[0] === 'batch').length, 3)
  assert.equal(admin.calls.filter(call => call[0] === 'upload' || call[0] === 'sign').length, 0)
  const legacy = await photos.cataloguePhotoLinks(fakeAdmin({ assets: [{ product_id: '__proto__', object_path: 'fc/legacy.png' }] }), 'fc')
  assert.equal(legacy.__proto__, 'https://storage.example/fc/legacy.png?token=private')
  await assert.rejects(photos.cataloguePhotoLinks(fakeAdmin({ assets, signError: { message: 'denied' } }), 'fc'), /Could not sign/)
})
test('expired thumbnail links retry the authenticated endpoint exactly once, without changing the saved photo URL', () => {
  const Image = load('src/components/fc/CatalogueImage.tsx').default
  let failures = 0
  const image = Image({ src: '/api/fc/readymade?image=p', signedSrc: 'https://storage.example/expired', onError: () => failures++ })
  const target = { src: image.props.src, getAttribute() { return this.src } }
  image.props.onError({ currentTarget: target })
  assert.equal(target.src, '/api/fc/readymade?image=p')
  assert.equal(failures, 0)
  image.props.onError({ currentTarget: target })
  assert.equal(failures, 1)
  assert.equal(image.props.src, 'https://storage.example/expired')
})
test('photo endpoint keeps authentication and fabric-kind checks before returning cached private links', async () => {
  process.env.CATALOGUE_PHOTO_STORAGE_ENABLED = 'true'
  let session = null
  const admin = fakeAdmin({ assets: [{ product_id: 'p', object_path: 'fc/hash.png' }], type: 'fabric' })
  const route = load('src/app/api/fc/readymade/route.ts', {
    '@supabase/supabase-js': { createClient: () => admin },
    '@/lib/server-auth': { getSessionUser: () => session },
  })
  const { NextRequest } = require('next/server')
  const request = suffix => new NextRequest(`http://localhost/api/fc/readymade?image=p${suffix}`)
  assert.equal((await route.GET(request('&storeId=fc'))).status, 401)
  assert.equal(admin.calls.length, 0)
  session = { role: 'admin' }
  assert.equal((await route.GET(request(''))).status, 404)
  const response = await route.GET(request('&storeId=fc'))
  assert.equal(response.status, 307)
  assert.match(response.headers.get('location'), /^https:\/\/storage.example\//)
  assert.equal(response.headers.get('cache-control'), 'private, max-age=3000')
  assert.equal(admin.calls.filter(call => call[0] === 'upload').length, 0)
})

test('transferred fabric photo endpoint follows the exact Online source without copying branch data', async () => {
  const { NextRequest } = require('next/server')
  const branch = { type: 'Fabric', sourceFabricId: 'original', imageUrl: null }
  const makeRoute = ({ ownImage = null, source = sourceImage, sourceError = null, signed = false, missing = false } = {}) => {
    const admin = fakeAdmin()
    admin.from = table => {
      admin.calls.push(['from', table])
      let scope
      const query = {
        select() { return query }, eq(key, value) { if (key === 'scope') scope = value; return query },
        in() { return query }, order() { return query },
        range: async () => ({ data: signed && scope === 'online' ? [{ product_id: 'original', object_path: 'online/original.png' }] : [], error: null }),
        maybeSingle: async () => table === 'fc_fabrics'
          ? { data: missing ? null : { ...branch, imageUrl: ownImage }, error: null }
          : { data: source ? { imageUrl: source } : null, error: sourceError },
      }
      return query
    }
    return { admin, api: load('src/app/api/fc/readymade/route.ts', {
      '@supabase/supabase-js': { createClient: () => admin },
      '@/lib/server-auth': { getSessionUser: () => ({ role: 'admin' }) },
    }) }
  }
  const request = store => new NextRequest(`http://localhost/api/fc/readymade?image=branch&storeId=${store}`)
  delete process.env.CATALOGUE_PHOTO_STORAGE_ENABLED
  for (const store of ['br', 'fc']) {
    const { api, admin } = makeRoute()
    const response = await api.GET(request(store))
    assert.equal(response.status, 200)
    assert.equal(await response.text(), 'hello')
    assert.deepEqual(admin.calls.filter(call => call[0] === 'from').map(call => call[1]), ['fc_fabrics', 'fabrics'])
    assert.equal(admin.calls.some(call => call[0] === 'rpc' || call[0] === 'upload'), false)
  }
  const own = makeRoute({ ownImage: 'data:image/png;base64,b3du' })
  assert.equal(await (await own.api.GET(request('br'))).text(), 'own')
  assert.equal(own.admin.calls.some(call => call[1] === 'fabrics'), false)
  assert.equal((await makeRoute({ source: null }).api.GET(request('br'))).status, 404)
  assert.equal((await makeRoute({ missing: true }).api.GET(request('br'))).status, 404)
  assert.equal((await makeRoute({ sourceError: { message: 'source unavailable' } }).api.GET(request('br'))).status, 500)
  process.env.CATALOGUE_PHOTO_STORAGE_ENABLED = 'true'
  const signed = makeRoute({ signed: true })
  const response = await signed.api.GET(request('br'))
  assert.equal(response.status, 307)
  assert.match(response.headers.get('location'), /online\/original\.png/)
  assert.equal(signed.admin.calls.some(call => call[0] === 'upload'), false)
})
