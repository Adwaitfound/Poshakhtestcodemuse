// Amazon SP-API client: Login With Amazon (LWA) token exchange + signed
// SP-API GET helper. Server-only — never import from client bundles.

const LWA_CLIENT_ID = process.env.AMAZON_LWA_CLIENT_ID?.trim()
const LWA_CLIENT_SECRET = process.env.AMAZON_LWA_CLIENT_SECRET?.trim()
const REFRESH_TOKEN = process.env.AMAZON_REFRESH_TOKEN?.trim()
const SELLER_ID = process.env.AMAZON_SELLER_ID?.trim()
const MARKETPLACE_ID = process.env.AMAZON_MARKETPLACE_ID?.trim() || 'A21TJRUUN4KGV' // Amazon.in
const ENDPOINT =
  process.env.AMAZON_SP_API_ENDPOINT?.trim() || 'https://sellingpartnerapi-eu.amazon.com'

export interface AmazonEnvError {
  ok: false
  message: string
}

export function assertAmazonEnv(): AmazonEnvError | null {
  if (!LWA_CLIENT_ID) return { ok: false, message: 'AMAZON_LWA_CLIENT_ID env var missing' }
  if (!LWA_CLIENT_SECRET) return { ok: false, message: 'AMAZON_LWA_CLIENT_SECRET env var missing' }
  if (!REFRESH_TOKEN) return { ok: false, message: 'AMAZON_REFRESH_TOKEN env var missing' }
  return null
}

export function getMarketplaceId(): string {
  return MARKETPLACE_ID
}

export function getSellerId(): string | undefined {
  return SELLER_ID
}

export function getEndpoint(): string {
  return ENDPOINT
}

// LWA token cache (access tokens typically live 1 hour)
let cachedToken: string | null = null
let cachedExpiresAt = 0

async function fetchAccessToken(): Promise<string> {
  const err = assertAmazonEnv()
  if (err) throw new Error(err.message)

  const res = await fetch('https://api.amazon.com/auth/o2/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'refresh_token',
      refresh_token: REFRESH_TOKEN!,
      client_id: LWA_CLIENT_ID!,
      client_secret: LWA_CLIENT_SECRET!,
    }),
  })

  if (!res.ok) {
    const text = await res.text().catch(() => '')
    throw new Error(`Amazon LWA token exchange failed: ${res.status} ${text.slice(0, 300)}`)
  }

  const data = (await res.json()) as { access_token: string; expires_in?: number }
  if (!data.access_token) throw new Error('Amazon token response missing access_token')

  cachedToken = data.access_token
  const ttlMs = (data.expires_in ?? 3600) * 1000
  cachedExpiresAt = Date.now() + ttlMs
  return cachedToken
}

export async function getAmazonAccessToken(): Promise<string> {
  if (cachedToken && Date.now() < cachedExpiresAt - 60_000) return cachedToken
  return fetchAccessToken()
}

/**
 * SP-API GET request with automatic rate-limit handling.
 * SP-API returns 429 with Retry-After header; we back off once.
 */
export async function spApiGet<T = unknown>(
  path: string,
  query: Record<string, string | number | undefined> = {},
): Promise<T> {
  const token = await getAmazonAccessToken()
  const url = new URL(ENDPOINT + path)
  for (const [k, v] of Object.entries(query)) {
    if (v !== undefined && v !== null && v !== '') url.searchParams.set(k, String(v))
  }

  const doFetch = () =>
    fetch(url.toString(), {
      method: 'GET',
      headers: {
        'x-amz-access-token': token,
        'Content-Type': 'application/json',
      },
    })

  let res = await doFetch()
  if (res.status === 429) {
    const retryAfter = parseInt(res.headers.get('retry-after') || '2', 10)
    await new Promise(r => setTimeout(r, Math.min(retryAfter, 30) * 1000))
    res = await doFetch()
  }

  if (!res.ok) {
    const text = await res.text().catch(() => '')
    throw new Error(`SP-API ${path} HTTP ${res.status}: ${text.slice(0, 500)}`)
  }

  return (await res.json()) as T
}
