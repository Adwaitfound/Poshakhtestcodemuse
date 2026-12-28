import { randomBytes, scrypt, timingSafeEqual } from 'node:crypto'
import type { SupabaseClient } from '@supabase/supabase-js'
import type { SessionUser } from '@/lib/server-auth'
import { offlineAccess } from '@/lib/team-access'

const KEY_LENGTH = 32
const COST = 16384

function derive(password: string, salt: Buffer): Promise<Buffer> {
  return new Promise((resolve, reject) => scrypt(password, salt, KEY_LENGTH, { N: COST, r: 8, p: 1 }, (error, key) => error ? reject(error) : resolve(key)))
}

export function passwordProblem(password: unknown): string {
  if (typeof password !== 'string' || password.length < 6) return 'Password must be at least 6 characters'
  if (password.length > 72) return 'Password must be 72 characters or fewer'
  if (password !== password.trim()) return 'Password cannot start or end with a space'
  return ''
}

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16)
  const key = await derive(password, salt)
  return `scrypt$${COST}$${salt.toString('base64url')}$${key.toString('base64url')}`
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const [scheme, cost, salt, hash] = String(stored || '').split('$')
  if (scheme !== 'scrypt' || Number(cost) !== COST || !salt || !hash) return false
  const expected = Buffer.from(hash, 'base64url')
  const actual = await derive(password, Buffer.from(salt, 'base64url'))
  return expected.length === actual.length && timingSafeEqual(expected, actual)
}

export function normalizeUsername(value: unknown): string {
  return typeof value === 'string' ? value.trim().toLowerCase() : ''
}

// Team sessions stop working as soon as the admin deactivates the account or resets its password.
export async function activeTeamSession(admin: SupabaseClient, session: SessionUser | null): Promise<{ session: SessionUser | null; error?: string; retryable?: boolean }> {
  if (!session) return { session: null, error: 'Authentication required' }
  if (!session.teamMemberId) {
    if (session.role === 'staff') {
      const { data, error } = await admin.from('app_users').select('team_member_id').eq('name', session.name).maybeSingle()
      if (error) return { session: null, error: 'Staff access could not be verified. Please retry.', retryable: true }
      if (data?.team_member_id) return { session: null, error: 'Your accounts were combined. Sign in again with your team password.' }
    }
    return { session }
  }
  const { data, error } = await admin.from('offline_team_members')
    .select('id,username,display_name,role,store_id,active,password_changed_at').eq('id', session.teamMemberId).maybeSingle()
  if (error) return { session: null, error: 'Team access could not be verified. Please retry.', retryable: true }
  const changedAt = data?.password_changed_at ? Math.floor(new Date(data.password_changed_at).getTime() / 1000) : 0
  if (!data || !data.active || data.role !== session.teamRole || data.store_id !== session.storeId || (session.iat || 0) < changedAt) {
    return { session: null, error: 'This team account was changed or switched off. Sign in again.' }
  }
  return { session: { ...session, name: data.display_name, username: data.username } }
}

export async function logTeamActivity(admin: SupabaseClient, session: SessionUser | null, action: string, details: Record<string, unknown> = {}): Promise<void> {
  if (!session) return
  const { error } = await admin.from('offline_team_activity').insert({
    actor: session.name, team_role: session.teamRole || session.role, store_id: session.storeId || null, action, details,
  })
  if (error) console.error('Team activity log failed:', error.message)
}

// Keep the existing marker name, but derive bounded employee approval only from the verified session.
export function teamDiscountSelection(selection: unknown, session: SessionUser | null): unknown {
  if (!selection || typeof selection !== 'object' || Array.isArray(selection)) return selection
  const { managerApproval: _ignored, ...clean } = selection as Record<string, unknown>
  if (session && offlineAccess(session).manualDiscountLimit && clean.manual) return { ...clean, managerApproval: { by: session.name } }
  return clean
}
