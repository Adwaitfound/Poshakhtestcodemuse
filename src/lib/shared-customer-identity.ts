import { isBrStoreLead, isTeamMember, type AccessProfile } from './team-access'

export function sharedCustomerStore(profile?: AccessProfile | null): 'fc' | 'br' | null {
  if (isBrStoreLead(profile)) return 'br'
  return isTeamMember(profile) && profile.teamRole === 'staff' && profile.storeId === 'fc' ? 'fc' : null
}

export function customerBelongsToStore(data: Record<string, unknown>, store: string): boolean {
  const tags = Array.isArray(data.storeTags) ? data.storeTags : []
  return data.createdFromStore === store || tags.includes(store) || (!data.createdFromStore && tags.length === 0 && store === 'fc')
}

export function sharedCustomerIdentity(data: Record<string, unknown>): Record<string, unknown> {
  const fields = ['name', 'phone', 'customerPhone', 'address', 'createdFromStore', 'storeTags']
  return Object.fromEntries(fields.filter(field => field in data).map(field => [field, data[field]]))
}

export function customerWithVisibleOrderHistory(data: Record<string, unknown>, store: string, orderIds: ReadonlySet<string>, onlyOwnOrders = false): Record<string, unknown> {
  const tags = Array.isArray(data.storeTags) ? data.storeTags : []
  const exclusive = onlyOwnOrders && data.createdFromStore === store && tags.every(tag => tag === store)
  const visible = (value: unknown) => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return false
    const orderId = (value as Record<string, unknown>).orderId
    return typeof orderId === 'string' && orderId ? orderIds.has(orderId) : exclusive
  }
  const result = exclusive ? { ...data } : {
    ...sharedCustomerIdentity(data),
    ...Object.fromEntries(['email', 'birthday', 'isVIP', 'customerRevision', 'revision', 'updatedAt', 'appMeasurementsByGarment']
      .filter(field => field in data).map(field => [field, data[field]])),
  }
  if (Array.isArray(data.measurementHistory)) result.measurementHistory = data.measurementHistory.filter(visible)
  if (data.latestMeasurementProfile && !visible(data.latestMeasurementProfile)) delete result.latestMeasurementProfile
  if (data.measurementProfilesByGarment && typeof data.measurementProfilesByGarment === 'object' && !Array.isArray(data.measurementProfilesByGarment)) {
    result.measurementProfilesByGarment = Object.fromEntries(Object.entries(data.measurementProfilesByGarment).filter(([, value]) => visible(value)))
  }
  return result
}
