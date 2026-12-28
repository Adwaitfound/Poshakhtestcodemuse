import { createClient } from '@supabase/supabase-js'
import { NextResponse } from 'next/server'
import { setSessionCookie } from '@/lib/server-auth'
import { logTeamActivity, normalizeUsername, verifyPassword } from '@/lib/team-auth'

function cleanEnvValue(value?: string): string {
  return (value || '').replace(/\\n/g, '').trim()
}

// Service role key — server-only, never sent to browser
const supabaseAdmin = createClient(
  cleanEnvValue(process.env.NEXT_PUBLIC_SUPABASE_URL),
  cleanEnvValue(process.env.SUPABASE_SERVICE_ROLE_KEY),
  { auth: { persistSession: false } }
)

export async function POST(request: Request) {
  try {
    const { name, pin } = await request.json() as { name?: string; pin?: string }

    if (!name?.trim()) {
      return NextResponse.json({ ok: false, message: 'Name is required' }, { status: 400 })
    }

    const normalizedName = name.trim()

    // Internal and team accounts always require a PIN/password.
    if (!pin?.trim()) {
      return NextResponse.json({ ok: false, message: 'PIN required' }, { status: 401 })
    }

    const { data: appUser, error: userLookupError } = await supabaseAdmin
      .from('app_users')
      .select('name, role, pin, team_member_id')
      .eq('name', normalizedName)
      .maybeSingle()

    if (userLookupError) {
      console.error('App user login lookup failed:', userLookupError.message)
      return NextResponse.json({ ok: false, message: 'Login service unavailable. Check the Supabase server key.' }, { status: 503 })
    }

    if (!appUser || appUser.team_member_id) {
      const memberQuery = supabaseAdmin
        .from('offline_team_members')
        .select('id, username, display_name, role, store_id, password_hash, active')
      const { data: member, error: memberError } = await (appUser?.team_member_id
        ? memberQuery.eq('id', appUser.team_member_id)
        : memberQuery.eq('username', normalizeUsername(normalizedName))).maybeSingle()
      if (memberError && memberError.code !== 'PGRST205' && memberError.code !== '42P01') {
        console.error('Team login lookup failed:', memberError.message)
        return NextResponse.json({ ok: false, message: 'Login service unavailable. Check the Supabase server key.' }, { status: 503 })
      }
      if (!member) return NextResponse.json({ ok: false, message: appUser?.team_member_id ? 'Linked team account is unavailable. Ask the admin.' : 'User not found' }, { status: 401 })
      if (!member.active) return NextResponse.json({ ok: false, message: 'This account is switched off. Ask the admin.' }, { status: 401 })
      if (!(await verifyPassword(pin.trim(), member.password_hash))) {
        return NextResponse.json({ ok: false, message: 'Incorrect password' }, { status: 401 })
      }
      // Team accounts use the restricted Master Offline role, locked to one store.
      const user = { name: member.display_name, role: 'fc', teamRole: member.role as 'manager' | 'staff', storeId: member.store_id as 'fc' | 'br' | 'both', teamMemberId: member.id, username: member.username }
      await supabaseAdmin.from('offline_team_members').update({ last_login_at: new Date().toISOString() }).eq('id', member.id)
      await logTeamActivity(supabaseAdmin, user, 'login')
      const response = NextResponse.json({ ok: true, user })
      setSessionCookie(response, user)
      return response
    }

    if (!['admin', 'owner', 'staff', 'fc'].includes(String(appUser.role).toLowerCase())) {
      return NextResponse.json({ ok: false, message: 'This account no longer has app access' }, { status: 403 })
    }
    if (appUser.pin !== pin.trim()) {
      return NextResponse.json({ ok: false, message: 'Incorrect PIN' }, { status: 401 })
    }

    const response = NextResponse.json({
      ok: true,
      user: { name: appUser.name, role: appUser.role },
    })
    setSessionCookie(response, { name: appUser.name, role: appUser.role })
    return response
  } catch (e) {
    console.error('Login route error:', e)
    return NextResponse.json({ ok: false, message: 'Server error' }, { status: 500 })
  }
}
