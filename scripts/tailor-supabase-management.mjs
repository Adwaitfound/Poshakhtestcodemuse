import { execFileSync } from 'node:child_process'

export async function tailorManagementQuery(query) {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL
  if (!url) throw new Error('Load the local Supabase environment first.')
  const host = new URL(url).hostname
  if (!/^[a-z0-9]+\.supabase\.co$/.test(host)) throw new Error('Expected the configured hosted Supabase project.')
  let token = process.env.SUPABASE_ACCESS_TOKEN
  if (!token) {
    try {
      const stored = execFileSync('security', ['find-generic-password', '-s', 'Supabase CLI', '-a', 'supabase', '-w'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
      token = stored.startsWith('go-keyring-base64:') ? Buffer.from(stored.slice('go-keyring-base64:'.length), 'base64').toString('utf8')
        : stored.startsWith('go-keyring-encoded:') ? Buffer.from(stored.slice('go-keyring-encoded:'.length), 'hex').toString('utf8') : stored
    } catch {
      throw new Error('Existing Supabase CLI authorization could not be loaded locally. No sync performed.')
    }
  }
  if (!/^sbp_(oauth_)?[a-f0-9]{40}$/.test(token)) throw new Error('Invalid local Supabase management authorization.')
  const response = await fetch(`https://api.supabase.com/v1/projects/${host.split('.')[0]}/database/query`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ query }),
    signal: AbortSignal.timeout(120_000),
  })
  if (!response.ok) {
    const body = await response.json().catch(() => ({}))
    throw new Error(`Supabase administration failed (HTTP ${response.status}): ${typeof body.message === 'string' ? body.message.slice(0, 400) : 'query rejected'}`)
  }
  return response.json()
}
