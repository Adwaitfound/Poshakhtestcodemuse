import { test } from 'node:test'
import assert from 'node:assert/strict'
import { exportTailorFirestore, parseExportArgs } from '../export-tailor-firestore.mjs'

const prefix = 'projects/tailordaily/databases/(default)/documents'
const doc = (path, fields = {}) => ({ name: `${prefix}/${path}`, fields, createTime: '2026-01-01T00:00:00Z', updateTime: '2026-10-31T00:00:00Z' })

test('export preserves Firestore IDs/types, pages, subcollections and missing-parent descendants using only read operations', async () => {
  const calls = []
  const setup = doc('config/setup', { products: { arrayValue: { values: [{ mapValue: { fields: { name: { stringValue: 'Cotton' }, image: { stringValue: 'https://cdn.shopify.com/example.jpg' } } } }] } } })
  const payment = doc('ledger/payment-1', { amount: { integerValue: '9007199254740993' }, date: { timestampValue: '2026-10-30T00:00:00Z' } })
  const result = await exportTailorFirestore({ projectId: 'tailordaily', accessToken: 'test-token', fetchImpl: async (url, options) => {
    const parsed = new URL(url)
    const path = decodeURIComponent(parsed.pathname.split('/documents/')[1])
    calls.push({ path, method: options.method, token: parsed.searchParams.get('pageToken') })
    assert.equal(options.headers.Authorization, 'Bearer test-token')
    assert.ok(options.method === 'GET' || (options.method === 'POST' && path.endsWith(':listCollectionIds')))
    let body = {}
    if (path === 'config') body = { documents: [setup] }
    if (path === 'config/setup:listCollectionIds') body = { collectionIds: ['recipes'] }
    if (path === 'config/setup/recipes') body = { documents: [doc('config/setup/recipes/cotton')] }
    if (path === 'ledger') body = parsed.searchParams.has('pageToken') ? { documents: [payment] } : { documents: [doc('ledger/first')], nextPageToken: 'page-2' }
    if (path === 'priority_tasks') body = { documents: [doc('priority_tasks/task-1')] }
    if (path === 'settings') body = { documents: [{ name: `${prefix}/settings/deleted-parent` }] }
    if (path === 'settings/deleted-parent:listCollectionIds') body = JSON.parse(options.body).pageToken ? { collectionIds: ['archived'] } : { nextPageToken: 'child-page-2' }
    if (path === 'settings/deleted-parent/archived') body = { documents: [doc('settings/deleted-parent/archived/value')] }
    return { ok: true, json: async () => body }
  } })
  assert.equal(result.format, 'poshakh-tailor-firestore-export')
  assert.equal(result.documents.length, 6)
  assert.deepEqual(result.documents.find(value => value.path === 'config/setup').document, setup)
  assert.equal(result.documents.find(value => value.id === 'payment-1').document.fields.amount.integerValue, '9007199254740993')
  assert.deepEqual(result.collections.settings, [])
  assert.deepEqual(result.collections['settings/deleted-parent/archived'], ['settings/deleted-parent/archived/value'])
  assert.equal(calls.filter(call => call.path === 'ledger').length, 2)
})

test('empty collections are represented explicitly without invented data', async () => {
  const result = await exportTailorFirestore({ projectId: 'tailordaily', accessToken: 'test-token', fetchImpl: async () => ({ ok: true, json: async () => ({}) }) })
  assert.deepEqual(result.collections, { config: [], ledger: [], priority_tasks: [], settings: [] })
  assert.deepEqual(result.documents, [])
})

test('legacy preview reads only selected top-level collections without per-document discovery', async () => {
  const requests = []
  const result = await exportTailorFirestore({
    projectId: 'tailordaily', accessToken: 'test-token', includeSubcollections: false, collectionsToRead: ['ledger', 'priority_tasks', 'config'],
    fetchImpl: async (url, options) => {
      const path = new URL(url).pathname.split('/documents/')[1]
      requests.push(path)
      assert.equal(options.method, 'GET')
      assert.equal(new URL(url).searchParams.has('showMissing'), false)
      return { ok: true, json: async () => ({ documents: [doc(`${path}/value`)] }) }
    },
  })
  assert.deepEqual(requests, ['ledger', 'priority_tasks', 'config'])
  assert.equal(result.documents.length, 3)
  assert.equal(result.includesSubcollections, false)
  assert.deepEqual(result.rootCollections, requests)
})

test('authentication, permissions and later-page errors abort without success-shaped partial results', async () => {
  for (const status of [401, 403, 404, 503]) {
    await assert.rejects(exportTailorFirestore({ projectId: 'tailordaily', accessToken: 'test-token', fetchImpl: async () => ({ ok: false, status }) }), new RegExp(`HTTP ${status}`))
  }
  let count = 0
  await assert.rejects(exportTailorFirestore({ projectId: 'tailordaily', accessToken: 'test-token', fetchImpl: async () => {
    count++
    return count === 1 ? { ok: true, json: async () => ({ nextPageToken: 'next' }) } : { ok: false, status: 503 }
  } }), /HTTP 503/)
})

test('invalid identities, pagination and unexpected document paths fail explicitly', async () => {
  assert.throws(() => parseExportArgs(['--project', 'tailordaily']), /Usage/)
  assert.throws(() => parseExportArgs(['--project', 'tailordaily', '--output', 'file.json', '--project', 'other']), /Usage/)
  assert.throws(() => parseExportArgs(['--project', '../invalid', '--output', 'file.json']), /Usage/)
  assert.equal(parseExportArgs(['--project', 'tailordaily', '--output', '/tmp/export.json']).output, '/tmp/export.json')
  await assert.rejects(exportTailorFirestore({ projectId: 'tailordaily', accessToken: '' }), /authentication/)
  await assert.rejects(exportTailorFirestore({ projectId: 'tailordaily', accessToken: 'test-token', fetchImpl: async () => ({ ok: true, json: async () => ({ nextPageToken: 'same' }) }) }), /repeating pagination/)
  await assert.rejects(exportTailorFirestore({ projectId: 'tailordaily', accessToken: 'test-token', fetchImpl: async () => ({ ok: true, json: async () => ({ documents: [doc('unrelated/value')] }) }) }), /outside/)
  await assert.rejects(exportTailorFirestore({ projectId: 'tailordaily', accessToken: 'test-token', fetchImpl: async () => ({ ok: true, json: async () => ({ documents: [doc('config/setup'), doc('config/setup')] }) }) }), /duplicate/)
})
