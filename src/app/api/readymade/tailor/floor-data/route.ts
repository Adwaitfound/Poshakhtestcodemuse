import { NextRequest, NextResponse } from 'next/server'
import { getTailorFloorUser, requireSameOrigin } from '../access'
import type { SessionUser } from '@/lib/server-auth'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const COLLECTIONS = new Set(['ledger', 'priority_tasks', 'config'])
const TABLE = 'tailor_floor_documents'
const LIST_VIEW = 'tailor_floor_documents_list'

type CollectionName = 'ledger' | 'priority_tasks' | 'config'
type FloorDocument = { collection_name: CollectionName; document_id: string; data: Record<string, unknown> }

function authorize(user: SessionUser | null) {
  if (!user) return NextResponse.json({ error: 'Authentication required' }, { status: 401 })
  if (!['admin', 'staff'].includes(user.role)) return NextResponse.json({ error: 'Tailor Floor access required' }, { status: 403 })
  return null
}

function getSupabaseConfig() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL?.replace(/\\n/g, '').trim()
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY?.replace(/\\n/g, '').trim()
  return url && key ? { url, key } : null
}

function headers(key: string, prefer?: string): HeadersInit {
  return {
    apikey: key,
    Authorization: `Bearer ${key}`,
    'Content-Type': 'application/json',
    ...(prefer ? { Prefer: prefer } : {}),
  }
}

function validCollection(value: unknown): value is CollectionName {
  return typeof value === 'string' && COLLECTIONS.has(value)
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function responseDocument(row: FloorDocument) {
  return { ...row.data, id: row.document_id }
}

function writeFailure(problem: Record<string, unknown>, fallback: string) {
  const message = String(problem.message || problem.details || '')
  if (problem.code === 'PGRST202' || problem.code === '42501' || problem.code === '55000'
    || /readymade tailor floor has been retired|permission denied for (function|table)/i.test(message)) {
    return 'Apply Tailor Floor migration 20261031060000_tailor_independent_workflows.sql before saving. No stock was changed.'
  }
  return message || fallback
}

export async function GET(request: NextRequest) {
  const user = await getTailorFloorUser(request)
  const denied = authorize(user)
  if (denied) return denied
  const config = getSupabaseConfig()
  if (!config) return NextResponse.json({ error: 'Missing Supabase configuration' }, { status: 500 })

  const requestedCollection = request.nextUrl.searchParams.get('collection')
  const documentId = request.nextUrl.searchParams.get('documentId')
  const includeImages = request.nextUrl.searchParams.get('includeImages') === 'true'
  const activeTasks = request.nextUrl.searchParams.get('active') === 'true'
  if (requestedCollection && !validCollection(requestedCollection)) {
    return NextResponse.json({ error: 'Invalid Tailor Floor collection' }, { status: 400 })
  }
  if ((documentId && !requestedCollection) || (includeImages && !documentId)) {
    return NextResponse.json({ error: 'A collection and document ID are required for image data' }, { status: 400 })
  }
  if (activeTasks && (requestedCollection !== 'priority_tasks' || documentId)) {
    return NextResponse.json({ error: 'Active filtering requires the task collection without a document ID' }, { status: 400 })
  }

  const collections = requestedCollection ? [requestedCollection as CollectionName] : Array.from(COLLECTIONS)
  const sourceTable = includeImages || activeTasks ? TABLE : LIST_VIEW
  try {
    const groups = await Promise.all(collections.map(async collection => {
      const pageSize = 1000
      const documents: FloorDocument[] = []
      let afterDocumentId = ''
      while (true) {
        const query = new URLSearchParams({
          select: 'collection_name,document_id,data',
          collection_name: `eq.${collection}`,
          order: 'document_id.asc',
          limit: String(pageSize),
        })
        if (documentId) query.set('document_id', `eq.${documentId}`)
        else if (afterDocumentId) query.set('document_id', `gt.${afterDocumentId}`)
        if (activeTasks) query.set('data->>status', 'in.(pending,rejected,in_progress,awaiting_approval)')
        if (collection === 'ledger' && !documentId) query.set('data->>voidedAt', 'is.null')
        const result = await fetch(`${config.url}/rest/v1/${sourceTable}?${query}`, {
          headers: headers(config.key),
          cache: 'no-store',
          signal: AbortSignal.timeout(10000),
        })
        if (!result.ok) throw new Error(await result.text())
        const rows = await result.json() as FloorDocument[]
        documents.push(...rows)
        if (rows.length < pageSize) break
        afterDocumentId = rows[rows.length - 1].document_id
      }
      return [collection, documents.map(responseDocument)] as const
    }))
    const documents = Object.fromEntries(groups)
    return NextResponse.json({ documents }, { headers: { 'Cache-Control': 'no-store' } })
  } catch (error) {
    return NextResponse.json({ error: (error as Error).message || 'Failed to load Tailor Floor data' }, { status: 502 })
  }
}

export async function POST(request: NextRequest) {
  const user = await getTailorFloorUser(request)
  const denied = authorize(user)
  if (denied) return denied
  const originDenied = requireSameOrigin(request)
  if (originDenied) return originDenied
  const config = getSupabaseConfig()
  if (!config) return NextResponse.json({ error: 'Missing Supabase configuration' }, { status: 500 })

  const body = await request.json().catch(() => null) as { collection?: unknown; documentId?: unknown; data?: unknown } | null
  if (!body || !validCollection(body.collection) || !isRecord(body.data)) {
    return NextResponse.json({ error: 'Collection and document data are required' }, { status: 400 })
  }

  if (user?.role === 'staff') {
    const isProductionLog = body.collection === 'ledger' && body.data.type === 'production'
    const isWorkProgress = body.collection === 'priority_tasks' && (
      ['in_progress', 'completed'].includes(String(body.data.status)) || body.data.createdBy === 'Cut workflow'
    )
    if (!isProductionLog && !isWorkProgress) {
      return NextResponse.json({ error: 'Staff can only submit production and update assigned work' }, { status: 403 })
    }
  }

  const row: FloorDocument = {
    collection_name: body.collection,
    document_id: typeof body.documentId === 'string' && body.documentId.trim() ? body.documentId.trim() : crypto.randomUUID(),
    data: body.data,
  }
  try {
    const result = await fetch(`${config.url}/rest/v1/rpc/tailor_write_task_document`, {
      method: 'POST',
      headers: headers(config.key),
      body: JSON.stringify({ p_collection: row.collection_name, p_id: row.document_id, p_data: row.data, p_patch: false, p_actor: user?.name || 'Workspace' }),
      cache: 'no-store',
    })
    if (!result.ok) {
      const problem = await result.json().catch(() => ({}))
      const needsRestore = problem.code === 'PGRST202' || problem.code === '42501' || problem.code === '55000'
        || /readymade tailor floor has been retired|permission denied for (function|table)/i.test(String(problem.message || problem.details || ''))
      return NextResponse.json({ error: writeFailure(problem, 'Production save failed') }, { status: needsRestore ? 503 : 409 })
    }
    const document = await result.json()
    return NextResponse.json({ document }, { status: 201 })
  } catch (error) {
    return NextResponse.json({ error: (error as Error).message || 'Failed to save Tailor Floor document' }, { status: 502 })
  }
}

export async function PATCH(request: NextRequest) {
  const user = await getTailorFloorUser(request)
  const denied = authorize(user)
  if (denied) return denied
  const originDenied = requireSameOrigin(request)
  if (originDenied) return originDenied
  const config = getSupabaseConfig()
  if (!config) return NextResponse.json({ error: 'Missing Supabase configuration' }, { status: 500 })

  const body = await request.json().catch(() => null) as { collection?: unknown; documentId?: unknown; updates?: unknown } | null
  if (!body || !validCollection(body.collection) || typeof body.documentId !== 'string' || !isRecord(body.updates)) {
    return NextResponse.json({ error: 'Collection, document ID, and updates are required' }, { status: 400 })
  }

  if (user?.role === 'staff') {
    const staffTaskFields = new Set(['status', 'quantity', 'startedBy', 'startedAt'])
    if (body.collection !== 'priority_tasks' || Object.keys(body.updates).some(field => !staffTaskFields.has(field))) {
      return NextResponse.json({ error: 'Staff can only update work progress' }, { status: 403 })
    }
  }

  try {
    const updates = { ...body.updates }
    if (body.collection === 'ledger') {
      delete updates.floorDeliveredAt
      delete updates.liveStartedAt
      delete updates.liveSubmittedAt
      delete updates.livePieceStarts
    }
    const correctingLedger = body.collection === 'ledger' && Object.keys(updates).some(field => field !== 'qcStatus')
    const result = await fetch(`${config.url}/rest/v1/rpc/${correctingLedger ? 'tailor_correct_ledger_entry' : 'tailor_write_task_document'}`, {
      method: 'POST',
      headers: headers(config.key),
      body: JSON.stringify(correctingLedger
        ? { p_id: body.documentId, p_updates: updates, p_actor: user?.name || 'Workspace' }
        : { p_collection: body.collection, p_id: body.documentId, p_data: updates, p_patch: true, p_actor: user?.name || 'Workspace' }),
      cache: 'no-store',
    })
    if (!result.ok) {
      const problem = await result.json().catch(() => ({}))
      const needsRestore = problem.code === 'PGRST202' || problem.code === '42501' || problem.code === '55000'
        || /readymade tailor floor has been retired|permission denied for (function|table)/i.test(String(problem.message || problem.details || ''))
      return NextResponse.json({ error: needsRestore && correctingLedger
        ? 'Apply Tailor Floor migration 20261031080000_tailor_ledger_corrections.sql before editing entries. No stock was changed.'
        : writeFailure(problem, 'Production update failed') }, { status: needsRestore ? 503 : 409 })
    }
    const document = await result.json()
    return NextResponse.json({ document })
  } catch (error) {
    return NextResponse.json({ error: (error as Error).message || 'Failed to update Tailor Floor document' }, { status: 502 })
  }
}

export async function DELETE(request: NextRequest) {
  const user = await getTailorFloorUser(request)
  const denied = authorize(user)
  if (denied) return denied
  const originDenied = requireSameOrigin(request)
  if (originDenied) return originDenied
  if (user?.role !== 'admin') {
    return NextResponse.json({ error: 'Admin access required' }, { status: 403 })
  }
  const config = getSupabaseConfig()
  if (!config) return NextResponse.json({ error: 'Missing Supabase configuration' }, { status: 500 })

  const collection = request.nextUrl.searchParams.get('collection')
  const documentId = request.nextUrl.searchParams.get('documentId')
  if (!validCollection(collection) || !documentId) {
    return NextResponse.json({ error: 'Collection and document ID are required' }, { status: 400 })
  }

  if (collection === 'priority_tasks' || collection === 'ledger') {
    try {
      const result = await fetch(`${config.url}/rest/v1/rpc/${collection === 'ledger' ? 'tailor_void_ledger_entry' : 'tailor_manage_task'}`, {
        method: 'POST', headers: headers(config.key), cache: 'no-store',
        body: JSON.stringify(collection === 'ledger'
          ? { p_id: documentId, p_actor: user.name || 'Workspace' }
          : { p_task_id: documentId, p_action: 'delete', p_updates: {}, p_actor: user.name || 'Workspace' }),
      })
      if (!result.ok) {
        const problem = await result.json().catch(() => ({}))
        const needsRestore = problem.code === 'PGRST202' || problem.code === '42501' || problem.code === '55000'
          || /readymade tailor floor has been retired|permission denied for (function|table)/i.test(String(problem.message || problem.details || ''))
        return NextResponse.json({ error: needsRestore && collection === 'ledger'
          ? 'Apply Tailor Floor migration 20261031080000_tailor_ledger_corrections.sql before deleting entries. No stock was changed.'
          : writeFailure(problem, 'Could not delete task') }, { status: needsRestore ? 503 : 409 })
      }
      return NextResponse.json({ ok: true })
    } catch (error) {
      return NextResponse.json({ error: (error as Error).message || 'Could not delete task' }, { status: 502 })
    }
  }

  const query = new URLSearchParams({
    collection_name: `eq.${collection}`,
    document_id: `eq.${documentId}`,
  })
  const result = await fetch(`${config.url}/rest/v1/${TABLE}?${query}`, {
    method: 'DELETE',
    headers: headers(config.key, 'return=representation'),
    cache: 'no-store',
  })
  if (!result.ok) {
    const problem = await result.json().catch(() => ({}))
    const needsRestore = problem.code === '42501' || problem.code === '55000'
      || /readymade tailor floor has been retired|permission denied for (function|table)/i.test(String(problem.message || problem.details || ''))
    return NextResponse.json({
      error: writeFailure(problem, 'Could not delete Tailor Floor data'),
    }, { status: needsRestore ? 503 : 502 })
  }
  return NextResponse.json({ ok: true })
}
