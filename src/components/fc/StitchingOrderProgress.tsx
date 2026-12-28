import { QUALITY_LABELS, QUALITY_STAGES, qualityProgress, tailorDispatchProgress, type JobQualityChecks, type TailorDispatch } from '@/lib/stitching-quality'

interface Props {
  jobs: { id: string; status: string; sentToTailor?: TailorDispatch; tailoringStage?: string; tailorName?: string }[]
  checks?: Record<string, JobQualityChecks>
  compact?: boolean
}

export default function StitchingOrderProgress({ jobs, checks, compact = false }: Props) {
  if (!jobs.length) return null
  const dispatch = tailorDispatchProgress(jobs)
  const stages = jobs.some(job => job.tailoringStage) ? [
    { label: 'Assigned', count: jobs.filter(job => job.tailorName).length },
    { label: 'Sent to tailor', count: jobs.filter(job => ['Sent to tailor','Received from tailor','QC','Ready','Delivered'].includes(job.tailoringStage || '')).length },
    { label: 'Received from tailor', count: jobs.filter(job => ['Received from tailor','QC','Ready','Delivered'].includes(job.tailoringStage || '')).length },
    { label: 'QC passed', count: jobs.filter(job => ['Ready','Delivered'].includes(job.tailoringStage || '')).length },
    { label: 'Rework', count: jobs.filter(job => job.tailoringStage === 'Rework').length },
    { label: 'Delivered', count: jobs.filter(job => job.tailoringStage === 'Delivered').length },
  ] : [
    { label: 'Sent to tailor', count: dispatch.sent },
    ...QUALITY_STAGES.map((stage, index) => ({
      label: QUALITY_LABELS[stage],
      count: jobs.filter(job => qualityProgress(job.status, checks?.[job.id])[index].complete).length,
    })),
  ]
  return <ol aria-label="Stitching progress" className={`grid gap-2 ${compact ? 'grid-cols-1 sm:grid-cols-2' : 'grid-cols-2 sm:grid-cols-4'}`}>
    {stages.map(stage => <li key={stage.label} className="rounded-xl bg-emerald-950/60 px-3 py-2">
      <div className="flex items-center justify-between gap-2 text-xs"><span className="text-emerald-200">{stage.label}</span><strong className={stage.count === jobs.length ? 'text-lime-300' : 'text-white'}>{stage.count}/{jobs.length}</strong></div>
      <div className="mt-2 h-1 overflow-hidden rounded-full bg-emerald-900"><div className="h-full rounded-full bg-lime-400" style={{ width: `${stage.count / jobs.length * 100}%` }} /></div>
    </li>)}
  </ol>
}
