import { createUuid } from './create-uuid'

export function physicalBarcode(): string {
  return `POSH-U-${createUuid().replace(/-/g, '').toUpperCase()}`
}

export async function requireBarcodeSchema(): Promise<void> {
  const response = await fetch('/api/inventory/operations', { credentials: 'include', cache: 'no-store' })
  const result = await response.json()
  if (!response.ok || !result.ready) throw new Error(result.error || 'Universal stock migrations are pending. No stock entry was started.')
}

export function barcodeValue(raw: string): string {
  const input = raw.trim()
  if (!input || input.length > 2048) throw new Error('Barcode must contain 1 to 2048 characters')
  let value = input
  if (/^https?:\/\//i.test(input)) {
    const url = new URL(input)
    value = url.searchParams.get('barcode') || url.searchParams.get('sku') || url.searchParams.get('code') || url.searchParams.get('id') || ''
    if (!value) throw new Error('This QR link does not contain a barcode')
  } else if (input.startsWith('{')) {
    const decoded = JSON.parse(input)
    value = String(decoded.barcode || decoded.sku || decoded.code || decoded.id || decoded.orderNumber || '')
    if (!value) throw new Error('This QR code does not contain a barcode')
  }
  value = value.trim()
  if (!value || /[\x00-\x1F\x7F]/.test(value)) throw new Error('Invalid barcode characters')
  return value
}