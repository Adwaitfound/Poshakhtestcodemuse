// Shopify GraphQL Admin API helper using client_credentials grant.
// Server-only — never import from client bundles.

const SHOP = process.env.SHOPIFY_SHOP?.trim() // e.g. "0a939e-5c" (no .myshopify.com)
const CLIENT_ID = process.env.SHOPIFY_CLIENT_ID?.trim()
const CLIENT_SECRET = process.env.SHOPIFY_CLIENT_SECRET?.trim()
const API_VERSION = process.env.SHOPIFY_API_VERSION?.trim() || '2026-04'

const cachedTokens = new Map<'INR' | 'GBP', { token: string; expiresAt: number }>()

export interface ShopifyEnvError {
  ok: false
  message: string
}

function assertEnv(): ShopifyEnvError | null {
  if (!SHOP) return { ok: false, message: 'SHOPIFY_SHOP env var missing' }
  if (!CLIENT_ID) return { ok: false, message: 'SHOPIFY_CLIENT_ID env var missing' }
  if (!CLIENT_SECRET) return { ok: false, message: 'SHOPIFY_CLIENT_SECRET env var missing' }
  return null
}

export function getShopDomain(market: 'INR' | 'GBP' = 'INR'): string {
  const shop = market === 'GBP' ? process.env.SHOPIFY_UK_SHOP?.trim() : SHOP
  const domain = shop?.includes('.') ? shop : `${shop}.myshopify.com`
  if (!/^[a-z0-9][a-z0-9-]*\.myshopify\.com$/.test(domain)) throw new Error('Invalid Shopify server domain')
  return domain
}

async function fetchAccessToken(market: 'INR' | 'GBP'): Promise<string> {
  const clientId = market === 'GBP' ? process.env.SHOPIFY_UK_CLIENT_ID?.trim() : CLIENT_ID
  const clientSecret = market === 'GBP' ? process.env.SHOPIFY_UK_CLIENT_SECRET?.trim() : CLIENT_SECRET
  if (market === 'INR') {
    const err = assertEnv()
    if (err) throw new Error(err.message)
  }
  if (!clientId || !clientSecret) throw new Error('Shopify connection is not configured')

  const res = await fetch(`https://${getShopDomain(market)}/admin/oauth/access_token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
    body: new URLSearchParams({
      grant_type: 'client_credentials',
      client_id: clientId,
      client_secret: clientSecret,
    }),
  })

  if (!res.ok) {
    const text = await res.text().catch(() => '')
    throw new Error(`Shopify token exchange failed: ${res.status} ${text.slice(0, 300)}`)
  }

  const data = (await res.json()) as { access_token: string; expires_in?: number }
  if (!data.access_token) throw new Error('Shopify token response missing access_token')

  // expires_in is in seconds; default 24h if absent
  const ttlMs = (data.expires_in ?? 86_400) * 1000
  cachedTokens.set(market, { token: data.access_token, expiresAt: Date.now() + ttlMs })
  return data.access_token
}

export async function getAccessToken(market: 'INR' | 'GBP' = 'INR'): Promise<string> {
  const cached = cachedTokens.get(market)
  if (cached && Date.now() < cached.expiresAt - 60_000) return cached.token
  return fetchAccessToken(market)
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function shopifyGraphQL<T = any>(
  query: string,
  variables: Record<string, unknown> = {},
  market: 'INR' | 'GBP' = 'INR',
): Promise<T> {
  const token = await getAccessToken(market)
  const res = await fetch(`https://${getShopDomain(market)}/admin/api/${API_VERSION}/graphql.json`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Shopify-Access-Token': token,
    },
    body: JSON.stringify({ query, variables }),
  })

  if (!res.ok) {
    const text = await res.text().catch(() => '')
    throw new Error(`Shopify GraphQL HTTP ${res.status}: ${text.slice(0, 500)}`)
  }

  const json = (await res.json()) as { data?: T; errors?: unknown }
  if (json.errors) {
    throw new Error(`Shopify GraphQL errors: ${JSON.stringify(json.errors).slice(0, 500)}`)
  }
  if (!json.data) throw new Error('Shopify GraphQL returned no data')
  return json.data
}
