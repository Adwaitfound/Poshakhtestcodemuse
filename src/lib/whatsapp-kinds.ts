export const WHATSAPP_KINDS = ['bill_receipt', 'trial', 'ready', 'delivered'] as const
export type WhatsAppKind = typeof WHATSAPP_KINDS[number]

export const WHATSAPP_KIND_LABELS: Record<WhatsAppKind, string> = {
  bill_receipt: 'Thank-you + bill',
  trial: 'Trial is ready',
  ready: 'Order ready for pickup',
  delivered: 'Order delivered',
}
