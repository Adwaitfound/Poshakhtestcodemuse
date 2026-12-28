import { createHash } from 'crypto'

export type MarketingChannel = 'whatsapp' | 'email' | 'ads'

export function normalizeMarketingPhone(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const digits = value.replace(/[^\d+]/g, '')
  const bare = digits.replace(/^\+/, '')
  if (/^[6-9]\d{9}$/.test(bare)) return `+91${bare}`
  if (/^0[6-9]\d{9}$/.test(bare)) return `+91${bare.slice(1)}`
  if (/^91[6-9]\d{9}$/.test(bare)) return `+${bare}`
  if (digits.startsWith('+') && /^[1-9]\d{7,14}$/.test(bare)) return `+${bare}`
  return null
}

export function normalizeMarketingEmail(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const email = value.trim().toLowerCase()
  return /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email) && email.length <= 254 ? email : null
}

// Meta Customer List audiences require SHA-256 of normalised identifiers.
export function metaHash(value: string): string {
  return createHash('sha256').update(value.trim().toLowerCase()).digest('hex')
}

export function metaAudienceRow(contact: { phone: string | null; email: string | null }): string[] {
  return [contact.phone ? metaHash(contact.phone.replace(/^\+/, '')) : '', contact.email ? metaHash(contact.email) : '']
}

export function csvCell(value: unknown): string {
  const text = value == null ? '' : String(value)
  const safe = /^[=+\-@]/.test(text) && !/^\+\d+$/.test(text) ? `'${text}` : text
  return /[",\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe
}
