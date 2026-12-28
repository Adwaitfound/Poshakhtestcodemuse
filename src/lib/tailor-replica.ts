import type { SupabaseClient } from '@supabase/supabase-js'

export const TAILOR_REPLICA_MAX_BYTES = 12 * 1024 * 1024
export const TAILOR_REPLICA_MAX_OPERATIONS = 500
const PHOTO_MAX_LENGTH = 2 * 1024 * 1024
type JsonRecord = Record<string, unknown>
export type TailorReplicaOperation = {
  collection: 'ledger' | 'priority_tasks' | 'config'
  id: string
  kind: 'set' | 'update' | 'delete'
  data?: JsonRecord
}
export type TailorReplicaCommit = {
  action: 'commit'
  requestId: string
  expectedRevision: number
  operations: TailorReplicaOperation[]
}
export type TailorReplicaSnapshot = {
  revision: number
  ledger: Array<{ id: string } & JsonRecord>
  tasks: Array<{ id: string } & JsonRecord>
  setup: { tailors: string[]; products: Array<{ name: string; image: string }> }
}

export class TailorReplicaError extends Error {
  constructor(message: string, public status = 400, public code = 'INVALID_REQUEST') { super(message) }
}
function invalid(message: string): never { throw new TailorReplicaError(message) }
function record(value: unknown): value is JsonRecord {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}
function text(value: unknown, key: string, max = 500, required = false) {
  if (typeof value !== 'string' || value.length > max || (required && !value.trim()) || value.includes('\u0000')) invalid(`Invalid ${key}`)
}
function number(value: unknown, key: string, integer = false, max = 1_000_000_000) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > max || (integer && !Number.isSafeInteger(value))) invalid(`Invalid ${key}`)
}
function httpsImage(value: unknown, key: string) {
  text(value, key, 4096)
  if (!value) return
  try {
    const url = new URL(value as string)
    if (url.protocol !== 'https:' || !url.hostname || url.username || url.password) invalid(`Invalid ${key}: use an HTTPS image URL`)
  } catch { invalid(`Invalid ${key}: use an HTTPS image URL`) }
}
function photo(value: unknown, key: string) {
  if (value === null || value === '') return
  if (typeof value !== 'string' || value.length > PHOTO_MAX_LENGTH) invalid(`Invalid ${key}: photo exceeds 2 MB`)
  if (/^data:image\/(?:jpeg|png);base64,[A-Za-z0-9+/]+={0,2}$/.test(value)) {
    const data = value.slice(value.indexOf(',') + 1)
    if (data.length % 4 !== 0) invalid(`Invalid ${key}: malformed image data`)
    const signature = Buffer.from(data.slice(0, 16), 'base64')
    if (value.startsWith('data:image/png') ? signature.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a' : signature.subarray(0, 3).toString('hex') !== 'ffd8ff') invalid(`Invalid ${key}: image content does not match its format`)
    return
  }
  httpsImage(value, key)
}

// Updates are validated again as complete documents inside the locked SQL transaction.
export function validateTailorReplicaDocument(collection: TailorReplicaOperation['collection'], data: unknown, partial = false): asserts data is JsonRecord {
  if (!record(data)) invalid('Document data must be an object')
  const allowed = collection === 'config' ? ['tailors', 'products', 'updatedAt']
    : collection === 'ledger'
      ? ['type', 'date', 'tailor', 'product', 'sizes', 'pieceRate', 'platform', 'orderNumber', 'workType', 'totalPieces', 'amount', 'imageUrls', 'qcStatus', 'timestamp', 'note', 'periodStart', 'periodEnd', 'signature']
      : ['product', 'size', 'quantity', 'pieceRate', 'platform', 'assignee', 'priority', 'orderNumber', 'status', 'workType', 'createdAt', 'startedBy', 'startedAt']
  for (const key of Object.keys(data)) if (!allowed.includes(key)) invalid(`Unsupported document field: ${key}`)
  if (!partial) {
    const required = collection === 'config' ? ['tailors', 'products']
      : collection === 'ledger' ? ['type', 'date', 'tailor', 'amount'] : ['product', 'size', 'quantity', 'pieceRate', 'status']
    for (const key of required) if (!(key in data)) invalid(`Missing ${key}`)
    if (collection === 'ledger' && data.type === 'production') {
      for (const key of ['product', 'sizes', 'pieceRate', 'totalPieces', 'workType', 'qcStatus']) if (!(key in data)) invalid(`Missing ${key}`)
    }
  }
  for (const [key, value] of Object.entries(data)) {
    if (['pieceRate', 'amount', 'totalPieces', 'quantity'].includes(key)) {
      number(value, key, ['quantity', 'totalPieces'].includes(key), ['quantity', 'totalPieces'].includes(key) ? 1_000_000 : 1_000_000_000)
    } else if (key === 'sizes') {
      if (!record(value) || Object.keys(value).length > 100) invalid('Invalid sizes')
      for (const [size, quantity] of Object.entries(value)) { text(size, 'size', 40, true); number(quantity, 'size quantity', true, 1_000_000) }
    } else if (key === 'imageUrls') {
      if (!record(value) || Object.keys(value).some(slot => !['chest', 'waist', 'hip'].includes(slot))) invalid('Invalid QC photos')
      for (const [slot, image] of Object.entries(value)) photo(image, slot)
    } else if (key === 'signature') photo(value, key)
    else if (key === 'tailors') {
      if (!Array.isArray(value) || value.length > 500) invalid('Invalid tailors')
      value.forEach(name => text(name, 'tailor', 200, true))
      if (new Set(value).size !== value.length) invalid('Duplicate tailor names')
    } else if (key === 'products') {
      if (!Array.isArray(value) || value.length > 2000) invalid('Invalid products')
      for (const product of value) {
        if (!record(product) || Object.keys(product).some(k => !['name', 'image'].includes(k))) invalid('Invalid product')
        text(product.name, 'product name', 300, true); httpsImage(product.image, 'product image')
      }
      if (new Set(value.map(product => product.name)).size !== value.length) invalid('Duplicate product names')
    } else if (key === 'type') { if (!['production', 'payment'].includes(value as string)) invalid('Invalid ledger type') }
    else if (key === 'qcStatus') { if (!['pending', 'approved', 'rejected'].includes(value as string)) invalid('Invalid QC status') }
    else if (key === 'status') { if (!['pending', 'in_progress', 'completed', 'cancelled', 'rejected'].includes(value as string)) invalid('Invalid task status') }
    else if (key === 'workType') { if (!['Cut', 'Stitch', 'Both'].includes(value as string)) invalid('Invalid work type') }
    else if (key === 'priority') { if (!['1', '2', '3', '4', 'Urgent', 'High', 'Normal', 'Low'].includes(String(value)) || !['string', 'number'].includes(typeof value)) invalid('Invalid priority') }
    else if (['startedBy', 'startedAt'].includes(key) && value === null) continue
    else {
      text(value, key, key === 'note' ? 4000 : 500, ['tailor', 'product', 'size', 'date'].includes(key))
      if (['date', 'periodStart', 'periodEnd'].includes(key) && value !== '') {
        const date = new Date(`${value}T00:00:00Z`)
        if (!/^\d{4}-\d{2}-\d{2}$/.test(value as string) || !Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== value) invalid(`Invalid ${key}`)
      }
    }
  }
  if (!partial && collection === 'ledger' && data.type === 'production') {
    const pieces = Object.values(data.sizes as JsonRecord).reduce<number>((sum, quantity) => sum + (quantity as number), 0)
    if (pieces <= 0 || pieces !== data.totalPieces) invalid('Production quantities must match totalPieces')
    if (Math.abs((data.amount as number) - pieces * (data.pieceRate as number)) > 0.000001) invalid('Production amount must equal pieces × rate')
  }
  if (!partial && collection === 'priority_tasks' && data.quantity === 0 && data.status !== 'cancelled') invalid('Only cancelled tasks may have zero quantity')
}

export function parseTailorReplicaCommit(value: unknown): TailorReplicaCommit {
  if (!record(value) || value.action !== 'commit' || Object.keys(value).some(key => !['action', 'requestId', 'expectedRevision', 'operations'].includes(key))) invalid('Invalid commit request')
  if (typeof value.requestId !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value.requestId)) invalid('requestId must be a UUID')
  number(value.expectedRevision, 'expectedRevision', true, Number.MAX_SAFE_INTEGER)
  if (!Array.isArray(value.operations) || !value.operations.length || value.operations.length > TAILOR_REPLICA_MAX_OPERATIONS) invalid('A commit must contain 1–500 operations')
  const seen = new Set<string>()
  for (const operation of value.operations) {
    if (!record(operation) || Object.keys(operation).some(key => !['collection', 'id', 'kind', 'data'].includes(key))) invalid('Invalid operation')
    if (!['ledger', 'priority_tasks', 'config'].includes(operation.collection as string) || !['set', 'update', 'delete'].includes(operation.kind as string)) invalid('Invalid operation collection or kind')
    if (typeof operation.id !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(operation.id)) invalid('Invalid document id')
    if (operation.collection === 'config' && operation.id !== 'setup') invalid('Only config/setup is supported')
    const identity = `${operation.collection}/${operation.id}`
    if (seen.has(identity)) invalid('Combine changes to the same document into one operation')
    seen.add(identity)
    if (operation.kind === 'delete') { if ('data' in operation) invalid('Delete operations must not contain data') }
    else validateTailorReplicaDocument(operation.collection as TailorReplicaOperation['collection'], operation.data, operation.kind === 'update')
  }
  if (Buffer.byteLength(JSON.stringify(value), 'utf8') > TAILOR_REPLICA_MAX_BYTES) throw new TailorReplicaError('Commit exceeds 12 MB', 413, 'PAYLOAD_TOO_LARGE')
  return value as unknown as TailorReplicaCommit
}

function databaseError(error: { message?: string; code?: string }): never {
  const message = error.message || ''
  if (['PGRST202', '42883', '42P01'].includes(error.code || '')) {
    throw new TailorReplicaError('Apply 20261031010000_tailor_replica.sql before using Tailor Floor', 503, 'MIGRATION_REQUIRED')
  }
  if (message.startsWith('TAILOR_REPLICA_CONFLICT')) throw new TailorReplicaError('This workspace changed. Refresh before saving again.', 409, 'REVISION_CONFLICT')
  if (message.startsWith('TAILOR_REPLICA_REQUEST_REUSED')) throw new TailorReplicaError('This request ID was already used for a different change.', 409, 'REQUEST_ID_REUSED')
  if (message.startsWith('TAILOR_REPLICA_INVALID:')) throw new TailorReplicaError(message.slice('TAILOR_REPLICA_INVALID:'.length).trim(), 400, 'INVALID_REQUEST')
  console.error('[tailor-replica] Supabase request failed', error)
  throw new TailorReplicaError('Tailor Floor is unavailable. Nothing was confirmed; retry the same save.', 503, 'SERVICE_UNAVAILABLE')
}
export async function readTailorReplica(admin: SupabaseClient): Promise<TailorReplicaSnapshot> {
  const { data, error } = await admin.rpc('tailor_replica_snapshot')
  if (error) databaseError(error)
  if (!data) throw new TailorReplicaError('Tailor Floor returned no snapshot', 503, 'SERVICE_UNAVAILABLE')
  return data as TailorReplicaSnapshot
}
export async function commitTailorReplica(admin: SupabaseClient, commit: TailorReplicaCommit, actor: string): Promise<TailorReplicaSnapshot> {
  const { data, error } = await admin.rpc('tailor_replica_commit', { p_request: commit, p_actor: actor })
  if (error) databaseError(error)
  if (!data) throw new TailorReplicaError('Save was not confirmed. Retry the same save.', 503, 'SERVICE_UNAVAILABLE')
  return data as TailorReplicaSnapshot
}
