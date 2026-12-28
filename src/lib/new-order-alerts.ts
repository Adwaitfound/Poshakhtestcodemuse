export type AlertRow = {
  id: string; created_at?: string; createdAt?: string; createdBy?: string; status?: string; storeId?: string
  orderNumber?: string; appOrderRef?: string; purchaseId?: string; billKindForDisplay?: string
}

const RECENT_MS = 30 * 60_000

/**
 * New orders since the previous refresh, one per purchase (a Customer App order writes a product and a
 * tailoring bill). The first load only sets the baseline. Orders entered by staff (including this user) alert too.
 */
export function detectNewOrders<T extends AlertRow>(known: Set<string> | null, rows: T[], now = Date.now(), maxAge = RECENT_MS): T[] {
  if (!known) return []
  const groups = new Map<string, T>()
  for (const row of rows) {
    if (known.has(row.id) || row.status === 'Cancelled') continue
    const at = Date.parse(row.created_at || row.createdAt || '')
    if (!Number.isFinite(at) || now - at > maxAge) continue
    const key = row.appOrderRef || row.purchaseId || row.id
    const current = groups.get(key)
    // Open the tailoring bill when a purchase has both bills.
    if (!current || (current.billKindForDisplay === 'product' && row.billKindForDisplay !== 'product')) groups.set(key, row)
  }
  return Array.from(groups.values())
}

export function createOrderAlertTracker<T extends AlertRow>() {
  let known: Set<string> | null = null
  let purchases = new Set<string>()
  return {
    update(rows: T[], now = Date.now(), maxAge = RECENT_MS) {
      const fresh = detectNewOrders(known, rows, now, maxAge).filter(row => !purchases.has(row.appOrderRef || row.purchaseId || row.id))
      known = new Set(rows.map(row => row.id))
      purchases = new Set(rows.map(row => row.appOrderRef || row.purchaseId || row.id))
      return fresh
    },
  }
}

export function createOrderAlertMonitor<T extends AlertRow>(
  read: (oldest: number) => Promise<T[]>,
  onOrders: (orders: T[]) => void,
  onError: (error: unknown) => void,
  onRecovered: () => void,
  now: () => number = Date.now,
) {
  const tracker = createOrderAlertTracker<T>()
  let active = true
  let pending = false
  let lastCheck: number | null = null
  return {
    async check() {
      if (!active || pending) return
      pending = true
      const checkAt = now()
      const oldest = Math.min(checkAt - RECENT_MS, (lastCheck ?? checkAt) - 2000)
      try {
        const rows = await read(oldest)
        if (!active) return
        const fresh = tracker.update(rows, checkAt, checkAt - oldest)
        lastCheck = checkAt
        onRecovered()
        if (fresh.length) onOrders(fresh)
      } catch (error) {
        if (active) onError(error)
      } finally {
        pending = false
      }
    },
    stop() { active = false },
  }
}

let context: AudioContext | null = null
let cashBuffer: AudioBuffer | null = null
let cashBufferRequest: Promise<AudioBuffer> | null = null

function loadCashSound(ctx: AudioContext): Promise<AudioBuffer> {
  if (cashBuffer) return Promise.resolve(cashBuffer)
  if (!cashBufferRequest) {
    cashBufferRequest = fetch('/shopify-sale-sound.mp3', { cache: 'force-cache' })
      .then(response => {
        if (!response.ok) throw new Error(`Could not load the order sound (${response.status})`)
        return response.arrayBuffer()
      })
      .then(data => ctx.decodeAudioData(data))
      .then(buffer => {
        cashBuffer = buffer
        return buffer
      })
      .catch(error => {
        cashBufferRequest = null
        throw error
      })
  }
  return cashBufferRequest
}

/** Browsers only allow sound after the user has interacted with the page; call this from a click/tap. */
export async function unlockOrderSound() {
  if (typeof window === 'undefined') return false
  const Audio = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
  if (!Audio) return false
  context ||= new Audio()
  const ctx = context
  const resume = ctx.state === 'suspended' ? ctx.resume() : Promise.resolve()
  await Promise.all([resume, loadCashSound(ctx)])
  return ctx.state === 'running' && cashBuffer !== null
}

/** Play the user's authorized sale sound from the loaded audio asset. */
export function playCashSound() {
  if (!context || context.state !== 'running' || !cashBuffer) return false
  const source = context.createBufferSource()
  source.buffer = cashBuffer
  source.connect(context.destination)
  source.start()
  return true
}
