import { createHash } from 'node:crypto'
import type { SupabaseClient } from '@supabase/supabase-js'
import type { SessionUser } from '@/lib/server-auth'
import { offlineAccess } from '@/lib/team-access'
import { containsPrivateFinancials } from '@/lib/operations-data'

export function checkoutDraftOwner(session: SessionUser) {
  return createHash('sha256').update(JSON.stringify([session.role, session.teamMemberId || session.username || session.name])).digest('hex')
}

export function canReadSharedDraft(session: SessionUser, owner: string, data: unknown) {
  return owner === checkoutDraftOwner(session) || offlineAccess(session).canSeeCosts || !containsPrivateFinancials(data)
}

export async function resolveCheckoutDraftOwner(
  admin: SupabaseClient, session: SessionUser, id: string, storeId: string, billKind: string,
  orderId: string, editing: boolean, allowNew: boolean,
): Promise<{ owner: string } | { error: string; status: number }> {
  const result = await admin.from('offline_checkout_drafts')
    .select('owner_key,store_id,bill_kind,data').eq('id', id).maybeSingle()
  if (result.error) return { error: 'Could not verify the saved draft. Please retry.', status: 503 }
  const draft = result.data
  const owner = checkoutDraftOwner(session)
  if (!draft) return allowNew ? { owner } : { error: 'Draft not found or already billed', status: 404 }
  if (draft.store_id !== storeId || draft.bill_kind !== billKind || draft.data?.orderId !== orderId
    || Boolean(draft.data?.editing) !== editing || (editing && draft.owner_key !== owner)) {
    return { error: 'Draft not accessible for this checkout', status: 404 }
  }
  if (!canReadSharedDraft(session, draft.owner_key, draft.data)) {
    return { error: 'This draft contains private accounting fields. Ask an administrator to continue it.', status: 403 }
  }
  return { owner: draft.owner_key }
}
