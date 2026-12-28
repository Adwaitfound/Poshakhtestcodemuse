type Storage = Pick<globalThis.Storage, 'getItem' | 'setItem' | 'removeItem'>
export const SALE_HANDOFF_KEY = 'poshakh-scan-sale'

export function readSaleHandoff(storage: Storage): { storeId: 'fc' | 'br'; barcodes: string[] } | null {
  try {
    const value = JSON.parse(storage.getItem(SALE_HANDOFF_KEY) || 'null')
    if (!value || !['fc','br'].includes(value.storeId) || !Array.isArray(value.barcodes) || !value.barcodes.length || value.barcodes.length>500
      || value.barcodes.some((barcode: unknown) => typeof barcode !== 'string' || !barcode.trim())
      || new Set(value.barcodes).size!==value.barcodes.length || !Number.isFinite(value.createdAt)
      || Date.now()-value.createdAt>30*60*1000 || value.createdAt>Date.now()+5000) return null
    return { storeId: value.storeId, barcodes: value.barcodes }
  } catch { return null }
}

export function saveSaleHandoff(storage: Storage, storeId: 'fc' | 'br', barcodes: string[]): void {
  storage.setItem(SALE_HANDOFF_KEY,JSON.stringify({storeId,barcodes:Array.from(new Set(barcodes)),createdAt:Date.now()}))
}