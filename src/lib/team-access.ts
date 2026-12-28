export type TeamRole = 'manager' | 'staff'
export type OfflineStoreId = 'fc' | 'br'
// 'both' lets one staff account switch between FC and BR.
export type TeamStoreId = OfflineStoreId | 'both'

export const MANAGER_DISCOUNT_LIMIT = { percent: 25, amount: 2000 } as const
export const SAYALI_TEAM_MEMBER_ID = '7e00f447-4a98-49fd-a0d0-da8519068584'

export interface AccessProfile {
  role?: string
  teamRole?: string
  storeId?: string
  teamMemberId?: string
}

export function isOperationsManager(profile?: AccessProfile | null): boolean {
  return isTeamMember(profile) && profile.teamRole === 'manager' && Boolean(profile.teamMemberId)
}

// Papori's existing account has store operations access without Online workspace access.
export function isOfflineStoreLead(profile?: AccessProfile | null): boolean {
  return isTeamMember(profile) && profile.teamRole === 'staff' && profile.storeId === 'both'
    && profile.teamMemberId === '7cfe271b-386f-4b45-bcc7-87ea567d7010'
}

export function isBrStoreLead(profile?: AccessProfile | null): boolean {
  return isTeamMember(profile) && profile.teamRole === 'staff' && profile.storeId === 'br'
    && profile.teamMemberId === SAYALI_TEAM_MEMBER_ID
}

export function isScopedStoreLead(profile?: AccessProfile | null): boolean {
  return isOfflineStoreLead(profile) || isBrStoreLead(profile)
}

export function isBrBillingStaff(profile?: AccessProfile | null): boolean {
  return isTeamMember(profile) && profile.teamRole === 'staff' && profile.storeId === 'br'
    && profile.teamMemberId === '414fba42-63f8-4e75-a430-8e2d560459db'
}

export function isBrOnlyStaff(profile?: AccessProfile | null): boolean {
  return isBrStoreLead(profile) || isBrBillingStaff(profile)
}

export function isScopedStoreAccount(profile?: AccessProfile | null): boolean {
  return isScopedStoreLead(profile) || isBrBillingStaff(profile)
}

export function isOfflineOperationsLead(profile?: AccessProfile | null): boolean {
  return isOperationsManager(profile) || isScopedStoreLead(profile)
}

export function usesOfflineDataBroker(profile?: AccessProfile | null): boolean {
  return isOfflineOperationsLead(profile) || isBrBillingStaff(profile)
}

export function canManageOperations(profile?: AccessProfile | null): boolean {
  return ['admin', 'owner'].includes(String(profile?.role || '').toLowerCase()) || isOperationsManager(profile)
}

export function canManageOfflineOperations(profile?: AccessProfile | null): boolean {
  return ['admin', 'owner'].includes(String(profile?.role || '').toLowerCase()) || isOfflineOperationsLead(profile)
}

// Legacy business RPCs accept admin/staff/fc, not a separate operations capability.
export function operationsRpcRole(profile: AccessProfile): string {
  return isOfflineOperationsLead(profile) ? 'admin' : String(profile.role)
}

export function tailorFloorUser<T extends AccessProfile>(profile: T | null): T | null {
  if (!profile) return null
  const role = String(profile.role || '').toLowerCase()
  if (role === 'admin' || role === 'owner') return { ...profile, role: 'admin' }
  if (role === 'staff') return { ...profile, role: 'staff' }
  if (role === 'fc' && isTeamMember(profile)) return { ...profile, role: 'staff' }
  return null
}

export function isTeamMember(profile?: AccessProfile | null): profile is AccessProfile & { teamRole: TeamRole; storeId: TeamStoreId } {
  return profile?.role === 'fc' && (profile.teamRole === 'manager' || profile.teamRole === 'staff')
    && (profile.storeId === 'fc' || profile.storeId === 'br' || (profile.storeId === 'both' && profile.teamRole === 'staff'))
}

// Master Offline stores a team account may bill, count cash and add stock at.
export function teamOfflineStores(profile?: AccessProfile | null): OfflineStoreId[] | null {
  if (!isTeamMember(profile)) return null
  if (isOperationsManager(profile)) return ['fc', 'br']
  return profile.storeId === 'both' ? ['fc', 'br'] : [profile.storeId]
}

export function canUseTeamStore(profile: AccessProfile | null | undefined, store: unknown): boolean {
  if (isOperationsManager(profile)) return ['fc', 'br', 'online', 'fba'].includes(String(store))
  const stores = teamOfflineStores(profile)
  return !stores || stores.includes(store as OfflineStoreId)
}

export function teamStoreLabel(store?: string | null): string {
  return store === 'both' ? 'FC or BR' : String(store || '').toUpperCase()
}

export function offlineAccess(profile?: AccessProfile | null) {
  const role = String(profile?.role || '').toLowerCase()
  const isAdmin = role === 'admin' || role === 'owner'
  const operations = isOfflineOperationsLead(profile)
  const employeeDiscount = ['fc', 'staff', 'employee'].includes(role)
  const team = isTeamMember(profile) ? profile : null
  const teamRole = team?.teamRole || null
  const restricted = !!team || ['staff', 'employee', 'manager'].includes(role)
  return {
    isAdmin,
    teamRole,
    lockedStore: team && !isOperationsManager(profile) && team.storeId !== 'both' ? team.storeId : null,
    allowedStores: teamOfflineStores(profile) || (['fc', 'br'] as OfflineStoreId[]),
    // Store finance access is separate from permission to change accounting.
    canSeeMoney: !restricted || operations || isBrBillingStaff(profile),
    canSeeRevenue: !restricted && !operations || isOfflineStoreLead(profile),
    canSeeCosts: !restricted && !operations,
    canViewStoreFinance: !restricted && !operations || isOfflineStoreLead(profile),
    canBrowseCustomers: !restricted || operations || isBrBillingStaff(profile),
    canManagePrices: !restricted || operations && !isBrStoreLead(profile),
    canManageDiscounts: isAdmin,
    canManualDiscount: isAdmin || employeeDiscount,
    manualDiscountLimit: employeeDiscount && !operations ? MANAGER_DISCOUNT_LIMIT : null,
    canEditOrders: isAdmin || operations,
    canCancel: isAdmin,
    canApprove: isAdmin || teamRole === 'manager' && !operations,
    stockReceiptNeedsApproval: !!teamRole && !operations,
    canManageTeam: role === 'admin',
    canUseReadymades: isAdmin || teamRole === 'manager',
    canRecordCash: isAdmin || !!team && !operations,
  }
}

export function manualDiscountAmount(remainingBill: number, manual: { kind?: string; value?: number } | null | undefined): number {
  if (!manual) return 0
  const value = Number(manual.value) || 0
  return Math.round((manual.kind === 'percent' ? remainingBill * value / 100 : value) * 100) / 100
}

export function managerDiscountError(remainingBill: number, manual: { kind?: string; value?: number } | null | undefined): string {
  const amount = manualDiscountAmount(remainingBill, manual)
  if (amount > MANAGER_DISCOUNT_LIMIT.amount || amount > Math.round(remainingBill * MANAGER_DISCOUNT_LIMIT.percent) / 100) {
    return `Employee/manager discounts are limited to ${MANAGER_DISCOUNT_LIMIT.percent}% of the bill and ₹${MANAGER_DISCOUNT_LIMIT.amount.toLocaleString('en-IN')}. Ask the admin for a larger discount.`
  }
  return ''
}

export function canApproveRequest(profile: (AccessProfile & { teamMemberId?: string }) | null | undefined, request: { store_id: string; requested_team_role: string; requested_member_id?: string | null }): boolean {
  const access = offlineAccess(profile)
  if (access.isAdmin) return true
  if (isOfflineOperationsLead(profile)) return false
  // The manager approves BR staff stock only; FC staff and the manager's own Readymade stock go to the admin.
  return access.teamRole === 'manager' && request.store_id === 'br' && request.requested_team_role === 'staff'
    && Boolean(request.requested_member_id) && request.requested_member_id !== profile?.teamMemberId
}

// Stock locations a team account may see: own store, plus online Readymades for the manager.
export function teamStockStores(profile?: AccessProfile | null): string[] | null {
  if (!isTeamMember(profile)) return null
  const stores: string[] = teamOfflineStores(profile) || []
  if (isOperationsManager(profile)) return [...stores, 'online', 'fba']
  return profile.teamRole === 'manager' ? [...stores, 'online'] : stores
}
