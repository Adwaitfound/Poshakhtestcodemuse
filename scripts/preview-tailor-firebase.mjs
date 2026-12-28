import { readFileSync } from 'node:fs'
import { createSign } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { createClient } from '@supabase/supabase-js'
import { exportTailorFirestore } from './export-tailor-firestore.mjs'

export async function serviceAccountAccessToken(credential, fetchImpl = fetch) {
  if (credential.type !== 'service_account' || credential.project_id !== 'tailordaily'
    || typeof credential.client_email !== 'string' || !credential.client_email.endsWith('.gserviceaccount.com')
    || typeof credential.private_key !== 'string') throw new Error('Expected a local service-account credential for tailordaily.')
  const encode = value => Buffer.from(JSON.stringify(value)).toString('base64url')
  const now = Math.floor(Date.now() / 1000)
  const unsigned = `${encode({ alg: 'RS256', typ: 'JWT' })}.${encode({
    iss: credential.client_email,
    scope: 'https://www.googleapis.com/auth/datastore',
    aud: 'https://oauth2.googleapis.com/token',
    iat: now,
    exp: now + 3600,
  })}`
  let signature
  try {
    signature = createSign('RSA-SHA256').update(unsigned).sign(credential.private_key, 'base64url')
  } catch {
    throw new Error('The local service-account private key could not sign the authentication request.')
  }
  const response = await fetchImpl('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: `${unsigned}.${signature}` }),
    signal: AbortSignal.timeout(30_000),
  })
  if (!response.ok) throw new Error(`Google service-account authentication failed (HTTP ${response.status}). Check that this local key is still active; no import was performed.`)
  const result = await response.json()
  if (typeof result.access_token !== 'string' || !result.access_token || /\s/.test(result.access_token)) throw new Error('Google returned an invalid authentication response.')
  return result.access_token
}

export function decodeFirestoreValue(value) {
  if ('nullValue' in value) return null
  if ('stringValue' in value) return value.stringValue
  if ('booleanValue' in value) return value.booleanValue
  if ('integerValue' in value) {
    const number = Number(value.integerValue)
    if (!Number.isSafeInteger(number)) throw new Error('Firestore has an integer that cannot be represented safely in app JSON. Preview stopped.')
    return number
  }
  if ('doubleValue' in value) {
    if (!Number.isFinite(value.doubleValue)) throw new Error('Firestore has a non-finite number. Preview stopped.')
    return value.doubleValue
  }
  if ('timestampValue' in value) {
    const date = new Date(value.timestampValue)
    if (!Number.isFinite(date.getTime())) throw new Error('Firestore has an invalid timestamp. Preview stopped.')
    return date.toISOString()
  }
  if ('arrayValue' in value) return (value.arrayValue.values || []).map(decodeFirestoreValue)
  if ('mapValue' in value) return decodeFirestoreFields(value.mapValue.fields || {})
  throw new Error('Firestore has a field type not supported by the old app importer. Preview stopped for manual review.')
}

function decodeFirestoreFields(fields) {
  return Object.fromEntries(Object.entries(fields).map(([key, value]) => [key, decodeFirestoreValue(value)]))
}

export function compareTailorDocuments(exported, rows) {
  const existing = new Map()
  for (const row of rows) {
    const path = `${row.collection_name}/${row.document_id}`
    if (existing.has(path)) throw new Error('Duplicate Supabase document identity. Preview stopped.')
    existing.set(path, row.data)
  }
  const result = Object.fromEntries(['ledger', 'priority_tasks', 'config'].map(name => [name, {
    firebase: 0, supabase: rows.filter(row => row.collection_name === name && (name !== 'config' || row.document_id === 'setup')).length,
    newInFirebase: 0, identical: 0, conflicts: 0, supabaseOnly: 0, differingFields: {},
  }]))
  const seen = new Set()
  for (const entry of exported.documents) {
    const parts = entry.path.split('/')
    if (parts.length !== 2 || !(parts[0] in result) || (parts[0] === 'config' && parts[1] !== 'setup')) continue
    if (seen.has(entry.path)) throw new Error('Duplicate Firebase document identity. Preview stopped.')
    seen.add(entry.path)
    const stats = result[parts[0]]
    stats.firebase++
    const current = existing.get(entry.path)
    const source = decodeFirestoreFields(entry.document.fields || {})
    if (!existing.has(entry.path)) { stats.newInFirebase++; continue }
    if (isDeepStrictEqual(source, current)) { stats.identical++; continue }
    stats.conflicts++
    for (const field of new Set([...Object.keys(source), ...Object.keys(current || {})])) {
      if (!isDeepStrictEqual(source[field], current?.[field])) stats.differingFields[field] = (stats.differingFields[field] || 0) + 1
    }
  }
  for (const path of existing.keys()) {
    const [collection, id] = path.split('/')
    if (!(collection in result) || (collection === 'config' && id !== 'setup')) continue
    if (!seen.has(path)) result[collection].supabaseOnly++
  }
  return result
}

async function main() {
  if (process.argv.length > 2) throw new Error('Usage: GOOGLE_APPLICATION_CREDENTIALS=/local/key.json node --env-file=.env.local scripts/preview-tailor-firebase.mjs')
  const credentialPath = process.env.GOOGLE_APPLICATION_CREDENTIALS
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL?.trim()
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY?.trim()
  if (!credentialPath || !url || !key) throw new Error('Set the local credential path and load Supabase variables using --env-file=.env.local. Do not paste keys into chat.')
  let credential
  try { credential = JSON.parse(readFileSync(credentialPath, 'utf8')) } catch {
    throw new Error('Could not read the local service-account JSON. Its contents will not be displayed.')
  }
  const token = await serviceAccountAccessToken(credential)
  console.log('Read-only preview: reading tailordaily and preserved Supabase documents. No data writes or imports.')
  const exported = await exportTailorFirestore({ projectId: 'tailordaily', accessToken: token, includeSubcollections: false, collectionsToRead: ['ledger', 'priority_tasks', 'config'] })
  const admin = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } })
  const rows = []
  for (const collection of ['ledger', 'priority_tasks', 'config']) {
    for (let offset = 0; ; offset += 200) {
      let query = admin.from('tailor_floor_documents').select('collection_name,document_id,data').eq('collection_name', collection)
      if (collection === 'config') query = query.eq('document_id', 'setup')
      const { data, error } = await query.order('document_id').range(offset, offset + 199)
      if (error) throw new Error(`Supabase preview read failed (${error.code || 'unknown'}). No import was performed.`)
      if (!Array.isArray(data)) throw new Error('Supabase returned an invalid document list. Preview stopped.')
      rows.push(...data)
      if (data.length < 200) break
    }
  }
  const comparison = compareTailorDocuments(exported, rows)
  const setup = exported.documents.find(entry => entry.path === 'config/setup')
  const setupData = setup ? decodeFirestoreFields(setup.document.fields || {}) : {}
  console.log(JSON.stringify({
    project: 'tailordaily',
    comparison,
    setup: {
      firebaseProducts: Array.isArray(setupData.products) ? setupData.products.length : null,
      firebaseTailors: Array.isArray(setupData.tailors) ? setupData.tailors.length : null,
    },
    excludedFromImportPreview: ['settings', 'subcollections', 'config documents other than setup'],
    notes: ['Same IDs with differing data are conflicts, never automatic overwrites.', 'No records, photos, credentials, names or payment values are printed.', 'Settings are not read or imported into the restored floor.', 'Counts are read over time; pause edits during a final import preview.'],
  }, null, 2))
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch(error => {
    console.error(`Preview failed: ${error.message}`)
    process.exitCode = 1
  })
}
