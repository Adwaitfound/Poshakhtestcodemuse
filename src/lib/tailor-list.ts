export interface TailorList { tailors: string[]; rates?: Record<string, Record<string, number>> }

let cached: Promise<TailorList> | null = null

export function loadTailorList(force = false): Promise<TailorList> {
  if (!cached || force) {
    const request = fetch('/api/fc/tailors', { cache: 'no-store' }).then(async response => {
      const result = await response.json()
      if (!response.ok || !Array.isArray(result.tailors)) throw new Error(result.error || 'Could not load tailors')
      return result as TailorList
    })
    request.catch(() => { if (cached === request) cached = null })
    cached = request
  }
  return cached
}

export function tailorRate(list: TailorList | null, tailor: string, garment?: string): number | null {
  const byService = list?.rates?.[tailor]
  if (!byService || !garment) return null
  const key = Object.keys(byService).find(service => service.toLowerCase() === garment.toLowerCase())
  return key === undefined ? null : byService[key]
}
