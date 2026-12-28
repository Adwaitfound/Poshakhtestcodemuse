// WhatsApp Cloud API template messages from the Poshakh business number.
// Disabled until WHATSAPP_ACCESS_TOKEN, WHATSAPP_PHONE_NUMBER_ID and the template name are set.
export type WhatsAppConfig = { token: string; phoneNumberId: string; template: string; language: string; apiVersion: string }

export function whatsAppTemplateConfig(env: Record<string, string | undefined>, templateKey: string): WhatsAppConfig | null {
  const token = env.WHATSAPP_ACCESS_TOKEN?.trim() ?? ''
  const phoneNumberId = env.WHATSAPP_PHONE_NUMBER_ID?.trim() ?? ''
  const template = env[templateKey]?.trim() ?? ''
  const language = env.WHATSAPP_TEMPLATE_LANGUAGE?.trim() || 'en'
  const apiVersion = env.WHATSAPP_API_VERSION?.trim() || 'v23.0'
  if (!token || !/^\d{5,20}$/.test(phoneNumberId) || !/^[a-z0-9_]{1,512}$/.test(template)) return null
  if (!/^[a-z]{2,3}(_[A-Z]{2})?$/.test(language) || !/^v\d+\.\d+$/.test(apiVersion)) return null
  return { token, phoneNumberId, template, language, apiVersion }
}

/** National numbers are Indian; international recipients must provide their explicit E164 number. */
export async function sendWhatsAppTemplate(config: WhatsAppConfig, phone: string, parameters: string[], fetcher: typeof fetch = fetch) {
  const normalized = phone.trim().replace(/[\s()-]/g, '')
  const digits = /^\+[1-9]\d{7,14}$/.test(normalized) ? normalized.slice(1)
    : /^91[6-9]\d{9}$/.test(normalized) ? normalized : /^[6-9]\d{9}$/.test(normalized) ? `91${normalized}` : ''
  if (!digits) throw new Error('Invalid WhatsApp number')
  const response = await fetcher(`https://graph.facebook.com/${config.apiVersion}/${config.phoneNumberId}/messages`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${config.token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      messaging_product: 'whatsapp', recipient_type: 'individual', to: digits, type: 'template',
      template: { name: config.template, language: { code: config.language },
        components: [{ type: 'body', parameters: parameters.map(text => ({ type: 'text', text: text.slice(0, 200) })) }] },
    }),
    cache: 'no-store',
    signal: AbortSignal.timeout(10_000),
  })
  const body = await response.json().catch(() => null) as { messages?: { id?: unknown }[]; error?: { code?: unknown } } | null
  if (!response.ok || typeof body?.messages?.[0]?.id !== 'string') throw new Error(`WhatsApp rejected the message${typeof body?.error?.code === 'number' ? ` (${body.error.code})` : ''}`)
}
