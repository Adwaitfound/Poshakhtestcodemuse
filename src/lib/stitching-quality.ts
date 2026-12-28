export const QUALITY_STAGES = ['received', 'trial', 'delivered'] as const
export type QualityStage = typeof QUALITY_STAGES[number]
export const QUALITY_LABELS: Record<QualityStage, string> = {
  received: 'Received from tailor', trial: 'Trial', delivered: 'Delivered',
}
export interface QualityRecord {
  photos: string[]
  photoCount?: number
  completedAt: string
  completedBy: string
  skipReason?: string
}
export type JobQualityChecks = Partial<Record<QualityStage, QualityRecord>>

export interface TailorDispatch { sentAt: string; sentBy: string }

export function stitchingJobStatus(status: string, dispatch?: TailorDispatch, checks?: JobQualityChecks) {
  if (status === 'Delivered') return 'Delivered'
  if (checks?.trial) return 'Trial'
  if (checks?.received) return 'Received from tailor'
  if (status === 'Ready') return 'Ready'
  return dispatch ? 'Sent to tailor' : status === 'In progress' ? 'Stitching' : 'Not sent'
}

export function tailorDispatchProgress(jobs: { status?: string; sentToTailor?: TailorDispatch }[]) {
  const sent = jobs.filter(job => Boolean(job.sentToTailor)).length
  return { sent, total: jobs.length }
}

export function orderStitchingStatus(status: string, jobs: { status?: string; sentToTailor?: TailorDispatch }[] = []) {
  if (['Cancelled', 'Delivered', 'Paid'].includes(status)) return status
  const awaiting = jobs.filter(job => job.sentToTailor && job.status === 'In progress').length
  return awaiting ? awaiting === jobs.length ? 'Sent to tailor' : 'Partly sent to tailor' : status
}

export function qualityProgress(status: string, checks?: JobQualityChecks) {
  const historical = !checks && ['Ready', 'Delivered'].includes(status)
  return QUALITY_STAGES.map(stage => ({
    stage, label: QUALITY_LABELS[stage], record: checks?.[stage],
    complete: Boolean(checks?.[stage]) || status === 'Delivered' || (historical && stage !== 'delivered'),
    historical: !checks?.[stage] && (status === 'Delivered' || (historical && stage !== 'delivered')),
  }))
}
