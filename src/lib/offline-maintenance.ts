// Set true and redeploy to temporarily pause Master Offline without changing saved data.
export const MASTER_OFFLINE_PAUSED: boolean = false
export const OFFLINE_MAINTENANCE_MESSAGE = 'Master Offline is temporarily paused. Saved data is preserved. Readymade remains available to its existing accounts.'

export function offlineRequestPaused(pathname: string, method: string, search: URLSearchParams, role?: string): boolean {
  if (!MASTER_OFFLINE_PAUSED) return false
  if (pathname === '/api/fc/readymade') {
    // Online product photos are shared by Readymade, SKU Master and the scanner.
    return !(method === 'GET' && search.get('image') && !search.has('storeId')
      && !search.has('atStore') && !search.has('orderId')) || role === 'fc'
  }
  if (pathname === '/api/fc' || pathname.startsWith('/api/fc/')
    || pathname === '/api/team' || pathname.startsWith('/api/team/')) return true
  if (role === 'fc' && pathname.startsWith('/api/') && !pathname.startsWith('/api/auth/')) return true
  if (pathname.startsWith('/api/inventory/') || pathname.startsWith('/api/barcode/')) {
    return ['storeId', 'store', 'atStore', 'locationType', 'location'].some(key => ['fc', 'br'].includes(search.get(key) || ''))
  }
  return false
}
