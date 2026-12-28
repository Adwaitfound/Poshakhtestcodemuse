import type { SupabaseClient } from '@supabase/supabase-js'

export type CatalogueUnit = { product_id?: string | null; location_type: string }
export type BranchCatalogueProduct = {
  id: string
  store_id: string
  itemType: string | null
  sellingPrice: unknown
  sourceFabricId: string | null
}
const columns = 'id,store_id,itemType:data->>itemType,sellingPrice:data->>sellingPrice,sourceFabricId:data->>sourceFabricId'

export async function loadBranchCatalogue(db: SupabaseClient, units: readonly CatalogueUnit[]) {
  const productIds = Array.from(new Set(units.map(unit => String(unit.product_id || '')).filter(Boolean)))
  const branches = new Map<string, BranchCatalogueProduct>()
  const branchIds = productIds.filter(id => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id))
  if (branchIds.length) {
    const { data, error } = await db.from('fc_fabrics').select(columns).in('id', branchIds)
    if (error) throw error
    for (const product of data || []) branches.set(product.id, product)
  }
  const stores = Array.from(new Set(units.map(unit => unit.location_type).filter(store => ['fc', 'br'].includes(store))))
  // Older labels can retain a branch ID while the destination uses its Online source ID.
  const sourceIds = Array.from(new Set([...productIds, ...Array.from(branches.values()).flatMap(product => product.sourceFabricId ? [product.sourceFabricId] : [])]))
  for (let start = 0; stores.length && start < sourceIds.length; start += 200) {
    for (let offset = 0; ; offset += 500) {
      const { data, error } = await db.from('fc_fabrics').select(columns)
        .in('store_id', stores).in('data->>sourceFabricId', sourceIds.slice(start, start + 200)).order('id').range(offset, offset + 499)
      if (error) throw error
      for (const product of data || []) branches.set(product.id, product)
      if (!data || data.length < 500) break
    }
  }
  return branches
}

export function branchCatalogueAtUnit(unit: CatalogueUnit, branches: ReadonlyMap<string, BranchCatalogueProduct>) {
  const productId = String(unit.product_id || '')
  const source = branches.get(productId)
  const identities = new Set([productId, ...(source?.sourceFabricId ? [source.sourceFabricId] : [])])
  const local = ['fc', 'br'].includes(unit.location_type) ? Array.from(branches.values()).filter(product =>
    product.store_id === unit.location_type && (identities.has(product.id) || product.sourceFabricId && identities.has(product.sourceFabricId))) : []
  return {
    source,
    local: local[0],
    error: local.length > 1 ? 'Ambiguous store stock identity. Reconcile this stock before continuing.' : '',
  }
}
