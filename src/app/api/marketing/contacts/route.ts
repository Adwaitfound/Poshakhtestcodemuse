import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@supabase/supabase-js'
import { getSessionUser } from '@/lib/server-auth'
import { activeTeamSession, logTeamActivity } from '@/lib/team-auth'
import { csvCell, metaAudienceRow, normalizeMarketingEmail, normalizeMarketingPhone, type MarketingChannel } from '@/lib/marketing-consent'
import { broadcastTags, storeSpendByPhone } from '@/lib/bitespeed'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const url = (process.env.NEXT_PUBLIC_SUPABASE_URL || '').trim()
const key = (process.env.SUPABASE_SERVICE_ROLE_KEY || '').trim()
const admin = url && key ? createClient(url, key, { auth: { persistSession: false } }) : null
const sources = new Set(['store_billing', 'shopify_checkout', 'whatsapp_optin_link', 'parcel_insert_qr', 'owner_attested_existing', 'customer_request'])
const origins = new Set(['store', 'readymade', 'shopify', 'website', 'whatsapp'])
const channels = new Set<MarketingChannel>(['whatsapp', 'email', 'ads'])
const managers = ['owner', 'admin']

async function authorize(request: NextRequest, managersOnly: boolean) {
  const raw = getSessionUser(request)
  if (!raw) return { response: NextResponse.json({ error: 'Authentication required' }, { status: 401 }) }
  const role = raw.role.toLowerCase()
  if (managersOnly ? !managers.includes(role) : ![...managers, 'fc', 'staff', 'employee'].includes(role)) {
    return { response: NextResponse.json({ error: managersOnly ? 'Owner or admin access required' : 'Staff access required' }, { status: 403 }) }
  }
  if (!admin) return { response: NextResponse.json({ error: 'Marketing contacts unavailable' }, { status: 503 }) }
  const live = await activeTeamSession(admin, raw)
  if (!live.session) return { response: NextResponse.json({ error: live.error || 'Authentication required' }, { status: 401 }) }
  return { session: live.session }
}

export async function POST(request: NextRequest) {
  const access = await authorize(request, false)
  if (access.response) return access.response
  const body = await request.json().catch(() => null)
  if (!body || typeof body !== 'object') return NextResponse.json({ error: 'Invalid request' }, { status: 400 })
  if (body.origin === 'amazon') return NextResponse.json({ error: 'Amazon buyer data cannot be used for marketing' }, { status: 400 })
  const phone = normalizeMarketingPhone(body.phone)
  const email = normalizeMarketingEmail(body.email)
  if (!phone && !email) return NextResponse.json({ error: 'A valid phone or email is required' }, { status: 400 })
  const source = sources.has(body.source) ? body.source : 'store_billing'
  if (source === 'owner_attested_existing' && !managers.includes(access.session!.role.toLowerCase())) {
    return NextResponse.json({ error: 'Only owners can record attested consent' }, { status: 403 })
  }
  const withdraw = body.withdraw === true
  if (!withdraw && body.respectOptOut === true) {
    // Default-ticked consent must not silently re-subscribe someone who opted out.
    for (const [column, value] of [['phone', phone], ['email', email]] as const) {
      if (!value) continue
      const { data: previous, error: lookupError } = await admin!.from('marketing_contacts').select('id').eq(column, value).not('opted_out_at', 'is', null).limit(1)
      if (lookupError) return NextResponse.json({ error: 'Could not check consent. Please retry.' }, { status: 503 })
      if (previous?.length) return NextResponse.json({ skipped: 'opted_out' })
    }
  }
  const { data, error } = await admin!.rpc('record_marketing_consent', {
    p_actor: access.session!.name,
    p_request: {
      phone, email, source, withdraw,
      name: typeof body.name === 'string' ? body.name.slice(0, 120) : null,
      origin: origins.has(body.origin) ? body.origin : 'store',
      offlineCustomerId: typeof body.offlineCustomerId === 'string' ? body.offlineCustomerId.slice(0, 200) : null,
      whatsapp: body.whatsapp === true, email_opt_in: body.emailOptIn === true, ads: body.ads === true,
    },
  })
  if (error || !data) return NextResponse.json({ error: error?.message.includes('Amazon') ? error.message : 'Could not save consent. Please retry.' }, { status: 503 })
  await logTeamActivity(admin!, access.session!, withdraw ? 'marketing_consent_withdrawn' : 'marketing_consent_recorded', { contactId: data.id, source })
  return NextResponse.json({ contact: { id: data.id, whatsapp: data.whatsapp_opt_in, email: data.email_opt_in, ads: data.ads_opt_in } })
}

export async function GET(request: NextRequest) {
  const access = await authorize(request, true)
  if (access.response) return access.response
  const channel = request.nextUrl.searchParams.get('channel') as MarketingChannel | null
  const format = request.nextUrl.searchParams.get('format') || 'json'
  if (channel && !channels.has(channel)) return NextResponse.json({ error: 'Unknown channel' }, { status: 400 })
  if (format === 'meta' && channel !== 'ads') return NextResponse.json({ error: 'Meta audience export requires channel=ads' }, { status: 400 })
  if (format === 'bitespeed' && channel !== 'whatsapp') return NextResponse.json({ error: 'Bitespeed broadcast export requires channel=whatsapp' }, { status: 400 })
  const contacts = []
  for (let offset = 0; ; offset += 1000) {
    let query = admin!.from('marketing_contacts')
      .select('id,phone,email,name,sources,whatsapp_opt_in,email_opt_in,ads_opt_in,consent_source,consent_at')
      .is('opted_out_at', null).order('created_at').range(offset, offset + 999)
    if (channel) query = query.eq(`${channel}_opt_in`, true)
    const { data, error } = await query
    if (error || !data) return NextResponse.json({ error: 'Could not load contacts' }, { status: 503 })
    contacts.push(...data)
    if (data.length < 1000) break
  }
  await logTeamActivity(admin!, access.session!, 'marketing_contacts_exported', { channel, format, count: contacts.length })
  const headers = { 'Cache-Control': 'private, no-store' }
  if (format === 'meta') {
    const csv = ['phone,email', ...contacts.map(contact => metaAudienceRow(contact).join(','))].join('\n')
    return new NextResponse(csv, { headers: { ...headers, 'Content-Type': 'text/csv', 'Content-Disposition': 'attachment; filename="meta-ads-consented-hashed.csv"' } })
  }
  if (format === 'bitespeed') {
    const bills = []
    for (let offset = 0; ; offset += 1000) {
      const { data, error } = await admin!.from('offline_orders')
        .select('id,phone:list_data->>phone,store:list_data->>storeId,total:list_data->>totalBill,date:list_data->>orderDate,status:list_data->>status')
        .order('id').range(offset, offset + 999)
      if (error || !data) return NextResponse.json({ error: 'Could not load store bills' }, { status: 503 })
      bills.push(...data)
      if (data.length < 1000) break
    }
    const history = storeSpendByPhone(bills)
    const rows = contacts.filter(contact => contact.phone).map(contact => {
      const visits = history.get(contact.phone!)
      return [contact.name || '', contact.phone!.slice(1), broadcastTags(contact.sources || [], visits).join(';'), visits?.lastDate || '', visits ? Math.round(visits.total) : 0].map(csvCell).join(',')
    })
    return new NextResponse(['name,phone,tags,last_store_visit,store_spend', ...rows].join('\n'), { headers: { ...headers, 'Content-Type': 'text/csv', 'Content-Disposition': 'attachment; filename="bitespeed-broadcast-list.csv"' } })
  }
  if (format === 'csv') {
    const columns = ['name', 'phone', 'email', 'sources', 'whatsapp_opt_in', 'email_opt_in', 'ads_opt_in', 'consent_source', 'consent_at'] as const
    const rows = contacts.map(contact => columns.map(column => {
      const value = contact[column]
      return csvCell(Array.isArray(value) ? value.join('|') : value)
    }).join(','))
    return new NextResponse([columns.join(','), ...rows].join('\n'), { headers: { ...headers, 'Content-Type': 'text/csv', 'Content-Disposition': `attachment; filename="marketing-${channel || 'all'}.csv"` } })
  }
  return NextResponse.json({ count: contacts.length, contacts }, { headers })
}
