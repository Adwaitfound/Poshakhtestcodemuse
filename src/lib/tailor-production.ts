import type { SupabaseClient } from '@supabase/supabase-js'

export type SizeQuantities = Record<string, number>
export type TailorProductionWorkType = 'Cut' | 'Stitch' | 'Both'
export type TailorProductionVariant = { sku: string; size: string }
export type TailorProductionProduct = {
  id: string; name: string; sku: string | null; variants: TailorProductionVariant[]
  parentFabricId: string | null; stock: SizeQuantities; imageUrl?: string
  lengthRequiredPerOutfit?: number
  stitchingCost?: number | null
  cuttingCost?: number | null
}
export type TailorProductionFabric = { id: string; name: string; metres: number; costPerMetre: number | null }
export type TailorProductionBatch = {
  id: string; taskId: string | null; revision: number
  status: 'queued' | 'in_production' | 'completed' | 'cancelled'
  productId: string; productName: string; sku: string | null; variants: TailorProductionVariant[]
  sizes: SizeQuantities; acceptedSizes: SizeQuantities; rejectedSizes: SizeQuantities; reworkSizes: SizeQuantities
  workType: TailorProductionWorkType; fabricId: string; fabricName: string; fabricCostPerMetre: number
  plannedMetres: number; cuttingRate: number; stitchingRate: number
  plannedFabricCost?: number
  fabricPlan?: { fabricId: string; fabricName: string; plannedMetres: number; fabricCostPerMetre: number }[]
  accessoriesCost: number; packagingCost: number; otherCost: number
  carriedCost: number; estimatedTotalCost: number; estimatedCostPerPiece: number
  tailor: string; date: string; parentBatchId: string | null; createdAt: string
  costingBatchId?: string; platform: string; orderNumber: string; priority: string
}
export type TailorProductionReceipt = {
  id: string; batchId: string; requestId: string; date: string; workType: TailorProductionWorkType
  productId: string; productName: string; variants: TailorProductionVariant[]
  accepted: SizeQuantities; rejected: SizeQuantities; rework: SizeQuantities
  actualFabricMetres: number; fabricCostPerMetre: number; fabricCost: number; earnedAmount: number
  fabricUsage?: { fabricId: string; fabricName: string; actualMetres: number; fabricCost: number }[]
  cuttingRate: number; stitchingRate: number; accessoriesCost: number; packagingCost: number; otherCost: number
  actualTotalCost: number; actualCostPerAcceptedPiece: number | null
  carriedCost: number
  workflow?: 'independent'
  estimatedLabourCost?: number
  hasImages?: boolean
  imageUrls: { chest?: string; waist?: string; hip?: string }; tailor: string; actor: string
  followOnBatchId: string | null; createdAt: string
}
export type TailorProductionWorkspace = {
  products: TailorProductionProduct[]; fabrics: TailorProductionFabric[]
  batches: TailorProductionBatch[]; receipts: TailorProductionReceipt[]; ready: boolean; warnings: string[]; workflowVersion: 2
  supportsSecondFabric?: boolean
}
type CommandBase = { requestId: string; expectedRevision: number }
export type TailorProductionCreate = CommandBase & {
  action: 'create'; productId: string; sizes: SizeQuantities
  workType: TailorProductionWorkType; fabricId?: string; plannedMetres: number
  secondFabric?: { fabricId: string; plannedMetres: number }
  cuttingRate: number; stitchingRate: number; accessoriesCost: number; packagingCost: number; otherCost: number
  tailor: string; date: string; platform?: string; orderNumber?: string; priority?: string
}
export type TailorProductionReceive = CommandBase & {
  action: 'receive'; batchId: string; date: string; actualFabricMetres: number
  actualSecondFabricMetres?: number
  accepted: SizeQuantities; rejected: SizeQuantities; rework: SizeQuantities
  imageUrls: TailorProductionReceipt['imageUrls']; confirmed: true; notes?: string
}
export type TailorProductionCommand = TailorProductionCreate | TailorProductionReceive | (CommandBase & {
  action: 'start' | 'return-to-queue' | 'cancel'; batchId: string
})
export const TAILOR_PRODUCTION_MAX_BYTES = 7 * 1024 * 1024
export class TailorProductionError extends Error {
  constructor(message: string, public status = 400, public code = 'INVALID_REQUEST') { super(message) }
}
function invalid(message: string): never { throw new TailorProductionError(message) }
function object(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}
function text(value: unknown, name: string, max = 200) {
  if (typeof value !== 'string' || !value.trim() || value !== value.trim() || value.length > max || /[\u0000-\u001f]/.test(value)) invalid(`Invalid ${name}`)
}
function number(value: unknown, name: string, integer = false) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 1_000_000 || (integer && !Number.isSafeInteger(value))) invalid(`Invalid ${name}`)
}
function quantities(value: unknown, name: string, positive = false) {
  if (!object(value) || Object.keys(value).length > 30) invalid(`Invalid ${name}`)
  let total = 0
  for (const [size, quantity] of Object.entries(value)) { text(size, 'size', 40); number(quantity, `${name} quantity`, true); total += quantity as number }
  if (total > 1_000_000 || (positive && total === 0)) invalid(`Invalid ${name} total`)
}
export function parseTailorProductionCommand(value: unknown): TailorProductionCommand {
  if (!object(value)) invalid('Request must be an object')
  const base = ['action', 'requestId', 'expectedRevision']
  const action = value.action
  const allowed = action === 'create' ? [...base, 'productId', 'sizes', 'workType', 'fabricId', 'plannedMetres', 'secondFabric', 'cuttingRate', 'stitchingRate', 'accessoriesCost', 'packagingCost', 'otherCost', 'tailor', 'date', 'platform', 'orderNumber', 'priority']
    : action === 'receive' ? [...base, 'batchId', 'date', 'actualFabricMetres', 'actualSecondFabricMetres', 'accepted', 'rejected', 'rework', 'imageUrls', 'confirmed', 'notes']
      : ['start', 'return-to-queue', 'cancel'].includes(String(action)) ? [...base, 'batchId'] : []
  if (!allowed.length || Object.keys(value).some(key => !allowed.includes(key))) invalid('Unsupported action or field')
  if (typeof value.requestId !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value.requestId)) invalid('requestId must be a UUID')
  number(value.expectedRevision, 'expectedRevision', true)
  if (action === 'create') {
    if (value.expectedRevision !== 0) invalid('New batches require revision zero')
    text(value.productId, 'productId'); text(value.tailor, 'tailor')
    if (value.fabricId !== undefined) text(value.fabricId, 'fabricId')
    if (value.secondFabric !== undefined) {
      const second = value.secondFabric
      if (!object(second) || Object.keys(second).some(key => !['fabricId', 'plannedMetres'].includes(key))) invalid('Invalid second fabric')
      text(second.fabricId, 'second fabric')
      number(second.plannedMetres, 'second fabric planned metres')
      if (second.fabricId === value.fabricId) invalid('Choose two different fabrics')
      if (second.plannedMetres === 0) invalid('Second fabric planned metres must be positive')
    }
    if (value.platform !== undefined) text(value.platform, 'platform')
    if (value.priority !== undefined) text(value.priority, 'priority', 40)
    if (value.orderNumber !== undefined && value.orderNumber !== '') text(value.orderNumber, 'orderNumber')
    quantities(value.sizes, 'sizes', true)
    if (!['Cut', 'Stitch', 'Both'].includes(String(value.workType))) invalid('Invalid workType')
    for (const key of ['plannedMetres', 'cuttingRate', 'stitchingRate', 'accessoriesCost', 'packagingCost', 'otherCost']) number(value[key], key)
    if (value.workType === 'Stitch' && value.cuttingRate !== 0) invalid('Stitch-only work cannot charge cutting labour')
    if (value.plannedMetres === 0) invalid('Planned fabric metres must be positive')
  } else {
    text(value.batchId, 'batchId')
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value.batchId as string)) invalid('batchId must be a UUID')
    if (action === 'receive') {
      if (value.confirmed !== true) invalid('Receipt confirmation is required')
      if (value.notes !== undefined && value.notes !== '') text(value.notes, 'notes', 2000)
      number(value.actualFabricMetres, 'actualFabricMetres')
      if (value.actualSecondFabricMetres !== undefined) number(value.actualSecondFabricMetres, 'actualSecondFabricMetres')
      for (const key of ['accepted', 'rejected', 'rework']) quantities(value[key], key)
      const total = ['accepted', 'rejected', 'rework'].reduce((sum, key) => sum + Object.values(value[key] as SizeQuantities).reduce((a, b) => a + b, 0), 0)
      if (total === 0 || total > 1_000_000) invalid('A receipt requires QC quantities')
      if (!object(value.imageUrls) || Object.keys(value.imageUrls).some(key => !['chest', 'waist', 'hip'].includes(key))) invalid('Invalid QC photos')
      for (const image of Object.values(value.imageUrls)) {
        if (typeof image !== 'string' || image.length > 2 * 1024 * 1024) invalid('Invalid QC photo')
        if (/^data:image\/(?:jpeg|png);base64,[A-Za-z0-9+/]+={0,2}$/.test(image)) {
          const data = image.slice(image.indexOf(',') + 1)
          const signature = Buffer.from(data.slice(0, 16), 'base64')
          if (data.length % 4 || (image.startsWith('data:image/png') ? signature.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a' : signature.subarray(0, 3).toString('hex') !== 'ffd8ff')) invalid('Malformed QC image')
        } else {
          try {
            const url = new URL(image)
            if (url.protocol !== 'https:' || !url.hostname || url.username || url.password || image.length > 4096) invalid('Use an HTTPS QC image')
          } catch { invalid('Use an HTTPS QC image') }
        }
      }
    }
  }
  if (action === 'create' || action === 'receive') {
    const date = value.date
    if (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date)) invalid('Invalid date')
    const parsed = new Date(`${date}T00:00:00Z`)
    if (!Number.isFinite(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== date) invalid('Invalid date')
  }
  return value as TailorProductionCommand
}
export function estimateTailorProductionCost(input: Pick<TailorProductionBatch, 'sizes' | 'plannedMetres' | 'plannedFabricCost' | 'fabricCostPerMetre' | 'cuttingRate' | 'stitchingRate' | 'accessoriesCost' | 'packagingCost' | 'otherCost' | 'workType'>) {
  const pieces = Object.values(input.sizes).reduce((sum, qty) => sum + qty, 0)
  const labour = input.workType === 'Cut' ? input.cuttingRate : input.workType === 'Stitch' ? input.stitchingRate : input.cuttingRate + input.stitchingRate
  const total = (input.plannedFabricCost ?? input.plannedMetres * input.fabricCostPerMetre) + pieces * labour + input.accessoriesCost + input.packagingCost + input.otherCost
  return { estimatedTotalCost: total, estimatedCostPerPiece: pieces ? total / pieces : 0 }
}
export async function loadTailorProduction(client: SupabaseClient): Promise<TailorProductionWorkspace> {
  const { data, error } = await client.rpc('tailor_production_costing_workspace')
  if (error) throw productionDatabaseError(error)
  if (data?.workflowVersion !== 2) throw productionDatabaseError({ code: 'PGRST202' })
  if (!data || !Array.isArray(data.batches) || !Array.isArray(data.receipts)) throw new TailorProductionError('Invalid production service response', 503, 'SERVICE_UNAVAILABLE')
  return data as TailorProductionWorkspace
}
export async function loadTailorProductionReceipt(client: SupabaseClient, receiptId: string): Promise<TailorProductionReceipt> {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(receiptId)) throw new TailorProductionError('Invalid receipt ID')
  const { data, error } = await client.rpc('tailor_production_costing_receipt', { p_id: receiptId })
  if (error) throw productionDatabaseError(error)
  if (!data) throw new TailorProductionError('Receipt not found', 404, 'NOT_FOUND')
  return data as TailorProductionReceipt
}
export async function commitTailorProduction(client: SupabaseClient, command: TailorProductionCommand, actor: string, role: string): Promise<TailorProductionWorkspace> {
  const workspace = await loadTailorProduction(client)
  if ((('secondFabric' in command) || ('actualSecondFabricMetres' in command)) && !workspace.supportsSecondFabric) {
    throw new TailorProductionError('Two-fabric production is not enabled on this database yet.', 409, 'SECOND_FABRIC_UNAVAILABLE')
  }
  const { data, error } = await client.rpc('tailor_production_costing_commit', { p_request: command, p_actor: actor, p_role: role })
  if (error) throw productionDatabaseError(error)
  if (!data || !Array.isArray(data.batches) || !Array.isArray(data.receipts)) throw new TailorProductionError('Invalid production service response', 503, 'SERVICE_UNAVAILABLE')
  return data as TailorProductionWorkspace
}
export function productionDatabaseError(error: { code?: string; message?: string }) {
  if (['PGRST202', '42883', '42P01'].includes(error.code || '')) return new TailorProductionError('Apply 20261031060000_tailor_independent_workflows.sql before using production costing', 503, 'MIGRATION_REQUIRED')
  const message = error.message || ''
  if (message.includes('REVISION_CONFLICT')) return new TailorProductionError('This batch changed. Refresh before saving.', 409, 'REVISION_CONFLICT')
  if (message.includes('REQUEST_CONFLICT')) return new TailorProductionError('This request ID was already used for a different operation.', 409, 'REQUEST_CONFLICT')
  if (error.code === 'P0001' || error.code === '22023') return new TailorProductionError(message, 409, 'PRODUCTION_CONFLICT')
  if (error.code === '42501') return new TailorProductionError('Production access denied', 403, 'FORBIDDEN')
  return new TailorProductionError('Production service unavailable. No changes were confirmed.', 503, 'SERVICE_UNAVAILABLE')
}
