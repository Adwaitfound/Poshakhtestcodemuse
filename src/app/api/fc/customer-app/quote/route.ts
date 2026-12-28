import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@supabase/supabase-js'
import { canUseTeamStore } from '@/lib/team-access'
import { getSessionUser } from '@/lib/server-auth'
import { activeTeamSession, logTeamActivity } from '@/lib/team-auth'
import { customerAppQuote, ukCustomerAppQuote, customerAppQuoteMessage, customerAppQuoteTemplate } from '@/lib/customer-app-quote'
import type { CustomerAppQuote } from '@/lib/offline-bill'
import { sendWhatsAppTemplate, whatsAppTemplateConfig } from '@/lib/whatsapp-message'
import { shopifyGraphQL } from '@/lib/shopify'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const url = (process.env.NEXT_PUBLIC_SUPABASE_URL || '').trim()
const key = (process.env.SUPABASE_SERVICE_ROLE_KEY || '').trim()
const admin = url && key ? createClient(url, key, { auth: { persistSession: false } }) : null
const roles = ['admin', 'owner', 'fc', 'staff', 'employee']
const headers = { 'Cache-Control': 'private, no-store' }
const fail = (error: string, status: number) => NextResponse.json({ error }, { status, headers })

type Bill = Record<string, unknown>

/** Signed-in staff and the Customer App quote request bill they opened. */
async function staffBill(request: NextRequest, orderId: unknown) {
  const raw = getSessionUser(request)
  if (!raw) return fail('Authentication required', 401)
  if (!roles.includes(raw.role.toLowerCase())) return fail('Order access required', 403)
  if (!admin) return fail('Order service unavailable', 503)
  const live = await activeTeamSession(admin, raw)
  if (!live.session) return fail(live.error || 'Authentication required', 401)
  if (typeof orderId !== 'string' || !orderId || orderId.length > 200) return fail('Choose a quote request', 400)
  const { data: row, error } = await admin.from('offline_orders').select('id,data').eq('id', orderId).maybeSingle()
  if (error) return fail('Could not load the order', 503)
  const bill = row?.data as Bill | undefined
  if (!row || !bill) return fail('Order not found', 404)
  if (bill.source !== 'customer-app' || typeof bill.appOrderRef !== 'string') return fail('Quotes can only be sent for Customer App requests', 400)
  if (!canUseTeamStore(live.session, bill.storeId)) return fail('This bill belongs to another store', 403)
  return { db: admin, session: live.session, id: row.id as string, bill, ref: bill.appOrderRef }
}

/** The customer's own estimate from the app: the fabric they picked (product bill) and the tailoring estimate. */
export async function GET(request: NextRequest) {
  const found = await staffBill(request, request.nextUrl.searchParams.get('orderId'))
  if (found instanceof NextResponse) return found
  const { data, error } = await found.db.from('offline_orders').select('list_data->billKind,list_data->quoteEstimate')
    .eq('list_data->>source', 'customer-app').eq('list_data->>appOrderRef', found.ref)
  if (error) return fail('Could not load the estimate', 503)
  const rows = (data || []) as { billKind?: string; quoteEstimate?: number }[]
  const sum = (product: boolean) => rows.filter(row => (row.billKind === 'product') === product).reduce((total, row) => total + Math.max(0, Number(row.quoteEstimate) || 0), 0)
  return NextResponse.json({ fabric: Math.round(sum(true)), tailoring: Math.round(sum(false)) }, { headers })
}

/** Cancel an unpaid quote request. Nothing was charged, so the bills just close and the Shopify draft is deleted. */
export async function DELETE(request: NextRequest) {
  let body: Record<string, unknown>
  try { body = await request.json() } catch { return fail('Invalid request', 400) }
  const found = await staffBill(request, body.orderId)
  if (found instanceof NextResponse) return found
  if (found.bill.appIntakeKind !== 'quote') return fail('Paid online orders are cancelled and refunded in Shopify', 409)
  const reason = typeof body.reason === 'string' ? body.reason.trim().slice(0, 300) : ''
  if (!reason) return fail('Enter a cancellation reason', 400)
  const uk = found.bill.appMarket === 'GB'
  const { error } = await found.db.rpc(uk ? 'cancel_uk_customer_app_quote' : 'cancel_customer_app_quote', {
    p_ref: found.ref, p_reason: reason, p_by: found.session.name, ...(uk ? { p_customer_id: null } : { p_phone: null }),
  })
  if (error) return fail(/Checkout has started/.test(error.message) ? error.message : /already been paid/.test(error.message) ? 'This request has already been paid' : 'Could not cancel the request', 409)
  await logTeamActivity(found.db, found.session, 'customer_app_quote_cancelled', { orderId: found.id, ref: found.ref, reason })
  const { data: intake } = await found.db.from('customer_app_intakes').select('draft_id').eq('ref', found.ref).maybeSingle()
  if (intake?.draft_id) await shopifyGraphQL('mutation($input: DraftOrderDeleteInput!) { draftOrderDelete(input: $input) { userErrors { message } } }', { input: { id: intake.draft_id } }, uk ? 'GBP' : 'INR')
    .catch(failure => console.error('Shopify draft delete failed:', failure))
  return NextResponse.json({ cancelled: true }, { headers })
}

/** Staff send (or revise) the price for a Customer App custom design request; the customer pays it in the app. */
export async function POST(request: NextRequest) {
  let body: Record<string, unknown>
  try { body = await request.json() } catch { return fail('Invalid request', 400) }
  const found = await staffBill(request, body.orderId)
  if (found instanceof NextResponse) return found
  const { db: admin, bill, ref } = found
  const live = { session: found.session }
  const row = { id: found.id }
  const uk = bill.appMarket === 'GB'
  let parsed: ReturnType<typeof customerAppQuote>
  try {
    parsed = uk ? await ukCustomerAppQuote(body, live.session.name, bill.quote as CustomerAppQuote | undefined)
      : customerAppQuote(body, live.session.name, new Date(), bill.quote as CustomerAppQuote | undefined)
  } catch (error) {
    console.error('UK quote pricing failed:', error)
    return fail('Could not refresh the GBP exchange rate. The quote was not sent. Please retry.', 503)
  }
  if ('error' in parsed) return fail(parsed.error, 400)
  if (bill.appIntakeKind !== 'quote') return fail('This request has already been paid', 409)
  if (bill.status === 'Cancelled') return fail('This request was cancelled', 409)

  const { error: rpcError } = await admin.rpc(uk ? 'send_uk_customer_app_quote' : 'send_customer_app_quote', { p_ref: ref, p_quote: parsed.quote })
  if (rpcError) return fail(/Checkout has started/.test(rpcError.message) ? rpcError.message : /already been paid/.test(rpcError.message) ? 'This request has already been paid' : 'Could not save the quote. Reload the order and try again.', 409)
  await logTeamActivity(admin, live.session, 'customer_app_quote_sent', { orderId: row.id, ref, fabric: parsed.quote.fabric, tailoring: parsed.quote.tailoring, dueNow: parsed.quote.dueNow })

  const text = customerAppQuoteMessage(ref, String(bill.customerName || ''), parsed.quote)
  const contact = String((uk ? bill.appCommunicationPhone : '') || bill.phone || '')
  const recipient = uk ? /^\+[1-9]\d{7,14}$/.test(contact) ? contact : '' : contact.replace(/\D/g, '').slice(-10)
  const whatsapp = recipient ? `https://wa.me/${uk ? recipient.slice(1) : `91${recipient}`}?text=${encodeURIComponent(text)}` : null
  // Automatic WhatsApp needs an approved template; the app shows the update either way and staff can still tap Send on WhatsApp.
  const config = whatsAppTemplateConfig(process.env, 'WHATSAPP_QUOTE_TEMPLATE')
  let notified = false
  if (config && recipient) {
    const garments = Array.isArray(bill.garments) ? bill.garments as { type?: string }[] : []
    notified = await sendWhatsAppTemplate(config, recipient, customerAppQuoteTemplate(String(bill.customerName || ''), garments[0]?.type || 'your custom design', parsed.quote))
      .then(() => true, failure => { console.error('Quote WhatsApp failed:', failure); return false })
  }
  return NextResponse.json({ quote: parsed.quote, whatsapp, text, notified }, { headers })
}
