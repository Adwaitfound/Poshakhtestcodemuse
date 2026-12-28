import { NextResponse } from 'next/server'
import { shopifyGraphQL } from '@/lib/shopify'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

// Topics we want real-time delivery for
const TOPICS = [
  'ORDERS_CREATE',
  'ORDERS_UPDATED',
  'ORDERS_FULFILLED',
  'ORDERS_CANCELLED',
  'ORDERS_PAID',
] as const

const LIST_QUERY = /* GraphQL */ `
  query Subs {
    webhookSubscriptions(first: 50) {
      nodes {
        id
        topic
        endpoint {
          __typename
          ... on WebhookHttpEndpoint { callbackUrl }
        }
      }
    }
  }
`

const DELETE_MUTATION = /* GraphQL */ `
  mutation DeleteSub($id: ID!) {
    webhookSubscriptionDelete(id: $id) {
      deletedWebhookSubscriptionId
      userErrors { field message }
    }
  }
`

const CREATE_MUTATION = /* GraphQL */ `
  mutation CreateSub($topic: WebhookSubscriptionTopic!, $callbackUrl: URL!) {
    webhookSubscriptionCreate(
      topic: $topic,
      webhookSubscription: { format: JSON, callbackUrl: $callbackUrl }
    ) {
      webhookSubscription { id topic }
      userErrors { field message }
    }
  }
`

function buildCallbackUrl(req: Request): string {
  const explicit = process.env.SHOPIFY_WEBHOOK_URL?.trim()
  if (explicit) return explicit
  const url = new URL(req.url)
  // Prefer the canonical production host if we recognize it
  const host = req.headers.get('x-forwarded-host') || url.host
  const proto = req.headers.get('x-forwarded-proto') || url.protocol.replace(':', '')
  return `${proto}://${host}/api/shopify/webhook`
}

export async function POST(req: Request) {
  try {
    // Same-origin guard OR matching CRON_SECRET
    const secret = process.env.CRON_SECRET?.trim()
    const provided = req.headers.get('x-cron-secret')?.trim() ||
                     req.headers.get('authorization')?.replace(/^Bearer\s+/i, '').trim()
    const origin = req.headers.get('origin') || ''
    const host = req.headers.get('host') || ''
    const sameOrigin = origin && host && origin.includes(host)
    if (!sameOrigin && provided !== secret) {
      return NextResponse.json({ ok: false, message: 'Unauthorized' }, { status: 401 })
    }

    const callbackUrl = buildCallbackUrl(req)

    // 1. List existing webhooks and remove any pointing at our callback (clean slate)
    const list = await shopifyGraphQL<{
      webhookSubscriptions: {
        nodes: Array<{
          id: string
          topic: string
          endpoint: { __typename: string; callbackUrl?: string }
        }>
      }
    }>(LIST_QUERY)

    const removed: string[] = []
    for (const sub of list.webhookSubscriptions.nodes) {
      const url = sub.endpoint?.callbackUrl
      if (url && url.endsWith('/api/shopify/webhook')) {
        const del = await shopifyGraphQL<{
          webhookSubscriptionDelete: {
            deletedWebhookSubscriptionId: string | null
            userErrors: Array<{ message: string }>
          }
        }>(DELETE_MUTATION, { id: sub.id })
        if (del.webhookSubscriptionDelete.deletedWebhookSubscriptionId) {
          removed.push(`${sub.topic}`)
        }
      }
    }

    // 2. Create fresh subscriptions for every topic we care about
    const created: string[] = []
    const errors: Array<{ topic: string; message: string }> = []
    for (const topic of TOPICS) {
      const res = await shopifyGraphQL<{
        webhookSubscriptionCreate: {
          webhookSubscription: { id: string; topic: string } | null
          userErrors: Array<{ field: string[]; message: string }>
        }
      }>(CREATE_MUTATION, { topic, callbackUrl })
      const ue = res.webhookSubscriptionCreate.userErrors
      if (ue && ue.length > 0) {
        errors.push({ topic, message: ue.map(e => e.message).join('; ') })
      } else if (res.webhookSubscriptionCreate.webhookSubscription) {
        created.push(topic)
      }
    }

    return NextResponse.json({
      ok: errors.length === 0,
      callbackUrl,
      removed,
      created,
      errors,
    })
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e)
    console.error('Webhook registration failed:', msg)
    return NextResponse.json({ ok: false, message: msg }, { status: 500 })
  }
}

export async function GET(req: Request) {
  // Same auth gate as POST, but read-only: list current subscriptions
  const secret = process.env.CRON_SECRET?.trim()
  const provided = req.headers.get('x-cron-secret')?.trim() ||
                   req.headers.get('authorization')?.replace(/^Bearer\s+/i, '').trim()
  const origin = req.headers.get('origin') || ''
  const host = req.headers.get('host') || ''
  const sameOrigin = origin && host && origin.includes(host)
  if (!sameOrigin && provided !== secret) {
    return NextResponse.json({ ok: false, message: 'Unauthorized' }, { status: 401 })
  }
  try {
    const list = await shopifyGraphQL<{
      webhookSubscriptions: {
        nodes: Array<{
          id: string
          topic: string
          endpoint: { __typename: string; callbackUrl?: string }
        }>
      }
    }>(LIST_QUERY)
    return NextResponse.json({ ok: true, subscriptions: list.webhookSubscriptions.nodes })
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e)
    return NextResponse.json({ ok: false, message: msg }, { status: 500 })
  }
}
