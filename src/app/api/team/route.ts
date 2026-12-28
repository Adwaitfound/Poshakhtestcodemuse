import { NextRequest, NextResponse } from 'next/server'
import { hashPassword, logTeamActivity, normalizeUsername, passwordProblem } from '@/lib/team-auth'
import { missingTeamSetup, teamFail, teamRequestContext } from '@/lib/team-server'
import { SAYALI_TEAM_MEMBER_ID } from '@/lib/team-access'

export const dynamic = 'force-dynamic'

const USERNAME = /^[a-z0-9._-]{3,32}$/
const MEMBER_FIELDS = 'id,username,display_name,role,store_id,active,last_login_at,password_changed_at,created_at,created_by'

function cleanName(value: unknown): string {
  return typeof value === 'string' ? value.trim().replace(/\s+/g, ' ').slice(0, 60) : ''
}

export async function GET(request: NextRequest) {
  const context = await teamRequestContext(request)
  if (context.response) return context.response
  const { admin, session } = context as Required<typeof context>
  if (session.role !== 'admin') return teamFail('Only the admin can manage the team', 403)
  const [members, cash, activity] = await Promise.all([
    admin.from('offline_team_members').select(MEMBER_FIELDS).order('created_at'),
    admin.from('offline_shift_cash_counts').select('*').order('created_at', { ascending: false }).limit(60),
    admin.from('offline_team_activity').select('*').order('created_at', { ascending: false }).limit(80),
  ])
  if (missingTeamSetup(members.error)) return NextResponse.json({ ready: false, members: [], cashCounts: [], activity: [] })
  const failed = members.error || cash.error || activity.error
  if (failed) return teamFail(failed.message, 502)
  return NextResponse.json({ ready: true, members: members.data, cashCounts: cash.data, activity: activity.data }, { headers: { 'Cache-Control': 'no-store' } })
}

export async function POST(request: NextRequest) {
  const context = await teamRequestContext(request)
  if (context.response) return context.response
  const { admin, session } = context as Required<typeof context>
  if (session.role !== 'admin') return teamFail('Only the admin can manage the team', 403)
  const body = await request.json().catch(() => null)
  if (!body || typeof body !== 'object') return teamFail('Invalid request')

  if (body.action === 'create') {
    const username = normalizeUsername(body.username)
    const displayName = cleanName(body.displayName) || username
    const role = body.role === 'manager' ? 'manager' : body.role === 'staff' ? 'staff' : ''
    const storeId = role === 'manager' ? 'br' : ['fc', 'br', 'both'].includes(body.storeId) ? body.storeId : ''
    if (!USERNAME.test(username)) return teamFail('Username must be 3–32 characters: letters, numbers, dot, dash or underscore')
    if (!role) return teamFail('Choose Manager or Staff')
    if (!storeId) return teamFail('Choose the store (FC, BR, or FC + BR)')
    if (username === 'sayali' && (role !== 'staff' || storeId !== 'br')) return teamFail('Sayali must be created as BR staff')
    const problem = passwordProblem(body.password)
    if (problem) return teamFail(problem)
    const [users, existing] = await Promise.all([
      admin.from('app_users').select('name').ilike('name', username).limit(1),
      admin.from('offline_team_members').select('id').eq('username', username).limit(1),
    ])
    if (users.error || existing.error) return teamFail('Could not verify username availability', 503)
    if (users.data?.length || existing.data?.length) return teamFail('That username is already used. Pick another.', 409)
    if (role === 'manager') {
      const { data: manager } = await admin.from('offline_team_members').select('username').eq('role', 'manager').eq('active', true).limit(1)
      if (manager?.length) return teamFail(`There is already an active manager (${manager[0].username}). Switch them off first.`, 409)
    }
    const { data, error } = await admin.from('offline_team_members').insert({
      ...(username === 'sayali' ? { id: SAYALI_TEAM_MEMBER_ID } : {}),
      username, display_name: displayName, role, store_id: storeId, password_hash: await hashPassword(body.password), created_by: session.name,
    }).select(MEMBER_FIELDS).single()
    if (missingTeamSetup(error)) return teamFail('Run the Master Offline team SQL migration first', 503)
    if (error) return teamFail(error.code === '23505' ? 'That username or manager slot is already taken' : error.message, 409)
    await logTeamActivity(admin, session, 'team_member_created', { username, role, storeId })
    return NextResponse.json({ member: data })
  }

  const id = typeof body.id === 'string' ? body.id : ''
  if (!id) return teamFail('Choose a team member')
  const { data: member, error: loadError } = await admin.from('offline_team_members').select(MEMBER_FIELDS).eq('id', id).maybeSingle()
  if (loadError) return teamFail(loadError.message, 502)
  if (!member) return teamFail('Team member not found', 404)
  const now = new Date().toISOString()
  let updates: Record<string, unknown>

  if (body.action === 'reset_password') {
    const problem = passwordProblem(body.password)
    if (problem) return teamFail(problem)
    updates = { password_hash: await hashPassword(body.password), password_changed_at: now }
  } else if (body.action === 'deactivate') {
    updates = { active: false, password_changed_at: now }
  } else if (body.action === 'activate') {
    if (member.role === 'manager') {
      const { data: manager } = await admin.from('offline_team_members').select('id').eq('role', 'manager').eq('active', true).neq('id', id).limit(1)
      if (manager?.length) return teamFail('Another manager is active. Switch them off first.', 409)
    }
    updates = { active: true, password_changed_at: now }
  } else if (body.action === 'update') {
    const displayName = cleanName(body.displayName)
    if (!displayName) return teamFail('Enter a display name')
    updates = { display_name: displayName }
    if (member.role === 'staff' && ['fc', 'br', 'both'].includes(body.storeId) && body.storeId !== member.store_id) {
      // Moving a staff member to another store signs them out so the new store lock applies.
      updates.store_id = body.storeId
      updates.password_changed_at = now
    }
  } else {
    return teamFail('Choose a supported team action')
  }

  const { data, error } = await admin.from('offline_team_members').update(updates).eq('id', id).select(MEMBER_FIELDS).single()
  if (error) return teamFail(error.code === '23505' ? 'Only one manager can be active' : error.message, 409)
  await logTeamActivity(admin, session, `team_member_${body.action}`, { username: member.username })
  return NextResponse.json({ member: data })
}
