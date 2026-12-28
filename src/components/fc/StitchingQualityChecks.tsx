'use client'

import React, { useState } from 'react'
import { compressImage } from '@/lib/utils'
import { qualityProgress, type JobQualityChecks, type QualityStage } from '@/lib/stitching-quality'

interface Props {
  jobId: string
  status: string
  checks?: JobQualityChecks
  disabled: boolean
  balanceDue: number
  onComplete: (stage: QualityStage, photos: string[], skipReason: string) => Promise<boolean>
}

export default function StitchingQualityChecks({ jobId, status, checks, disabled, balanceDue, onComplete }: Props) {
  const [photos, setPhotos] = useState<string[]>([])
  const [skipReason, setSkipReason] = useState('')
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const progress = qualityProgress(status, checks)
  const next = progress.find(stage => !stage.complete)
  const blocked = disabled || loading
  async function addPhotos(files: FileList | null) {
    if (!files?.length) return
    setLoading(true); setError('')
    try {
      if (photos.length + files.length > 4) throw new Error('Use up to four QC photos per stage')
      const images = await Promise.all(Array.from(files).map(file => compressImage(file, 1000, 1000, 0.8)))
      if (images.some(image => image.length > 2000000)) throw new Error('Photo is too large; crop it and retry')
      setPhotos(previous => [...previous, ...images])
    } catch (failure) { setError(failure instanceof Error ? failure.message : 'Could not load QC photos') }
    finally { setLoading(false) }
  }
  async function complete(skip = false) {
    if (!next) return
    setLoading(true); setError('')
    try {
      if (await onComplete(next.stage, skip ? [] : photos, skip ? skipReason.trim() : '')) {
        setPhotos([]); setSkipReason('')
      }
    } catch (failure) { setError(failure instanceof Error ? failure.message : 'Could not save QC') }
    finally { setLoading(false) }
  }
  return <section aria-label={`Stage quality checks ${jobId}`} className="space-y-3 rounded-xl border border-emerald-700 p-3">
    <h4 className="font-bold text-lime-200">Stage quality checks</h4>
    <ol className="grid grid-cols-3 gap-2">{progress.map(stage => <li key={stage.stage} className={`min-w-0 rounded-lg border p-2 text-xs ${stage.complete ? 'border-lime-400 bg-emerald-900' : 'border-emerald-800'}`}>
      <p className="font-bold">{stage.label}<span className={`mt-1 block ${stage.complete ? 'text-lime-200' : 'text-emerald-300'}`}>{stage.complete ? 'Complete' : 'Pending'}</span></p>
      {stage.historical && <p className="text-xs">Previously completed · no new photo required</p>}
      {stage.record && <details className="mt-1"><summary className="min-h-11 cursor-pointer py-2 text-xs">View proof</summary><p className="break-words text-xs">{stage.record.completedBy} · {new Date(stage.record.completedAt).toLocaleString('en-IN')}</p>
        {stage.record.skipReason && <p className="text-xs">Trial skipped: {stage.record.skipReason}</p>}
        <div className="flex flex-wrap gap-2">{stage.record.photos?.map((image, index) => <a key={index} href={image} target="_blank" rel="noreferrer"><img src={image} alt={`${stage.label} QC ${index + 1}`} className="h-20 w-20 rounded object-cover" /></a>)}</div>
      </details>}
    </li>)}</ol>
    {next && <fieldset disabled={blocked} className="space-y-2">
      <legend className="text-sm font-bold">{next.label} · at least one QC photo</legend>
      <div className="flex flex-wrap gap-2">{photos.map((image, index) => <div key={index}><img src={image} alt={`Pending QC ${index + 1}`} className="h-20 w-20 rounded object-cover" /><button type="button" className="min-h-11 text-xs text-red-200" onClick={() => setPhotos(previous => previous.filter((_, position) => position !== index))}>Remove photo {index + 1}</button></div>)}</div>
      <div className="flex flex-wrap gap-2">{(['Camera', 'Gallery'] as const).map(source => <label key={source} className="min-h-11 rounded-lg border border-emerald-700 px-3 py-2 text-sm">{source}<input aria-label={`${next.label} QC ${source} ${jobId}`} className="sr-only" type="file" accept="image/*" {...(source === 'Camera' ? { capture: 'environment' as const } : { multiple: true })} onChange={event => { void addPhotos(event.target.files); event.target.value = '' }} /></label>)}</div>
      {next.stage === 'delivered' && balanceDue > 0 && <p className="text-sm text-amber-200">Collect full bill payment before delivery.</p>}
      <button type="button" disabled={blocked || !photos.length || (next.stage === 'delivered' && balanceDue > 0)} onClick={() => void complete()} className="min-h-11 rounded-lg bg-emerald-800 px-3 font-bold disabled:opacity-40">{loading ? 'Saving...' : `Confirm ${next.label}`}</button>
      {next.stage === 'trial' && <div className="space-y-2"><label className="block text-xs">Reason for skipping trial<textarea aria-label={`Trial skip reason ${jobId}`} maxLength={300} value={skipReason} onChange={event => setSkipReason(event.target.value)} className="min-h-20 w-full rounded-lg bg-gray-950 p-2 text-white" /></label><button type="button" disabled={blocked || !skipReason.trim()} onClick={() => void complete(true)} className="min-h-11 rounded-lg border border-amber-700 px-3 text-sm disabled:opacity-40">Skip trial with reason</button></div>}
    </fieldset>}
    {error && <p role="alert" className="text-sm text-red-200">{error}</p>}
  </section>
}
