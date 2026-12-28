import { test } from 'node:test'
import assert from 'node:assert/strict'
import { generateKeyPairSync } from 'node:crypto'
import { compareTailorDocuments, decodeFirestoreValue, serviceAccountAccessToken } from '../preview-tailor-firebase.mjs'

test('preview distinguishes new, identical, conflicting and Supabase-only IDs without exposing payloads', () => {
  const entry = (path, name) => ({ path, document: { fields: { name: { stringValue: name } } } })
  const preview = compareTailorDocuments({ documents: [
    entry('ledger/same', 'Same'), entry('ledger/conflict', 'Firebase'), entry('ledger/new', 'New'),
    entry('config/setup', 'Setup'), entry('settings/private', 'Excluded'), entry('ledger/same/nested/child', 'Excluded'),
  ] }, [
    { collection_name: 'ledger', document_id: 'same', data: { name: 'Same' } },
    { collection_name: 'ledger', document_id: 'conflict', data: { name: 'Supabase' } },
    { collection_name: 'ledger', document_id: 'retained', data: {} },
    { collection_name: 'config', document_id: 'setup', data: { name: 'Setup' } },
  ])
  assert.deepEqual(preview.ledger, { firebase: 3, supabase: 3, newInFirebase: 1, identical: 1, conflicts: 1, supabaseOnly: 1, differingFields: { name: 1 } })
  assert.equal(preview.config.identical, 1)
  assert.doesNotMatch(JSON.stringify(preview), /"Firebase"|"Supabase"|"Same"/)
  assert.throws(() => compareTailorDocuments({ documents: [entry('ledger/x', 'a'), entry('ledger/x', 'a')] }, []), /Duplicate/)
})

test('Firestore conversion matches app JSON timestamps, primitive values and nested collections without unsafe numeric coercion', () => {
  assert.deepEqual(decodeFirestoreValue({ mapValue: { fields: {
    date: { timestampValue: '2026-10-31T00:00:00Z' },
    quantity: { integerValue: '10' },
    items: { arrayValue: { values: [{ booleanValue: true }, { nullValue: null }, { doubleValue: 2.5 }] } },
  } } }), { date: '2026-10-31T00:00:00.000Z', quantity: 10, items: [true, null, 2.5] })
  assert.throws(() => decodeFirestoreValue({ integerValue: '9007199254740993' }), /safely/)
  assert.throws(() => decodeFirestoreValue({ referenceValue: 'unknown' }), /not supported/)
  assert.throws(() => decodeFirestoreValue({ doubleValue: Infinity }), /non-finite/)
})

test('service-account authentication is restricted to intended project and trusted Google token endpoint', async () => {
  const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 })
  const credential = { type: 'service_account', project_id: 'tailordaily', client_email: 'test@tailordaily.iam.gserviceaccount.com', private_key: privateKey.export({ type: 'pkcs8', format: 'pem' }), token_uri: 'https://untrusted.invalid' }
  const token = await serviceAccountAccessToken(credential, async (url, options) => {
    assert.equal(url, 'https://oauth2.googleapis.com/token')
    assert.equal(options.method, 'POST')
    const payload = JSON.parse(Buffer.from(options.body.get('assertion').split('.')[1], 'base64url'))
    assert.equal(payload.aud, url)
    assert.equal(payload.scope, 'https://www.googleapis.com/auth/datastore')
    return { ok: true, json: async () => ({ access_token: 'mock-token' }) }
  })
  assert.equal(token, 'mock-token')
  await assert.rejects(serviceAccountAccessToken({ ...credential, project_id: 'other' }), /tailordaily/)
  await assert.rejects(serviceAccountAccessToken(credential, async () => ({ ok: false, status: 400 })), /HTTP 400/)
})
