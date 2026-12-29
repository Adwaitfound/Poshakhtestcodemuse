'use client'

import React, { useEffect, useRef, useState } from 'react'
import { createUuid } from '@/lib/create-uuid'
import { compressImage } from '@/lib/utils'
import { tailoringStage, type CustomerOrder } from '@/lib/customer-tailoring'
import type { CheckoutJob } from '@/lib/unified-checkout'
import { loadTailorList, type TailorList } from '@/lib/tailor-list'

const button = 'min-h-11 rounded-xl border border-violet-700 px-3 py-2 text-sm font-bold text-violet-100 disabled:opacity-40'
const field = 'min-h-11 w-full rounded-lg border border-emerald-700 bg-gray-950 p-3 text-base text-white'

export default function TailoringJobProgress({ order, job, disabled = false, disabledReason = '', canRescheduleDueDate = false, onSaved }: {
  order: CustomerOrder; job: CheckoutJob; disabled?: boolean; disabledReason?: string; canRescheduleDueDate?: boolean; onSaved: (order: CustomerOrder) => Promise<void>
}) {
  const [tailorList, setTailorList] = useState<TailorList | null>(null)
  const [tailorListError, setTailorListError] = useState('')
  useEffect(() => {
    let active = true
    loadTailorList().then(list => { if (active) setTailorList(list) })
      .catch(failure => { if (active) setTailorListError(failure instanceof Error ? failure.message : 'Could not load tailors') })
    return () => { active = false }
  }, [])
  const [tailor, setTailor] = useState(job.tailorName || '')
  const [dueDate, setDueDate] = useState(job.dueDate || '')
  useEffect(() => setDueDate(job.dueDate || ''), [job.id, job.dueDate])
  const onList = !!tailorList?.tailors.includes(tailor)
  const [reason, setReason] = useState('')
  const [photos, setPhotos] = useState<string[]>([])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const locked = useRef(false)
  const retry = useRef<{ signature: string; requestId: string } | null>(null)
  const stage = tailoringStage(job, order)
  async function act(action: string, passed?: boolean) {
    if (locked.current) return
    locked.current = true; setBusy(true); setError('')
    try {
      if (action === 'assign' && !tailorList?.tailors.includes(tailor)) throw new Error('Choose a tailor from the list')
      if (action === 'rework' && !reason.trim()) throw new Error('Explain what needs rework')
      if (action === 'reschedule_due_date' && !dueDate) throw new Error('Choose a delivery date')
      if (['qc', 'deliver'].includes(action) && !photos.length) throw new Error('Attach evidence photos before recording QC or delivery')
      const payload = { orderId: order.id, jobId: job.id, action, tailorName: tailor.trim(),
        photos: ['qc', 'ready', 'deliver'].includes(action) ? photos : [], reason: reason.trim(),
        ...(action === 'reschedule_due_date' ? { dueDate } : {}),
        ...(passed === undefined ? {} : { passed }), expectedRevision: order.checkoutRevision ?? order.updatedAt ?? order.createdAt }
      const signature = JSON.stringify(payload)
      if (!retry.current || retry.current.signature !== signature) retry.current = { signature, requestId: createUuid() }
      const response = await fetch('/api/fc/tailoring', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...payload, requestId: retry.current.requestId }) })
      const result = await response.json()
      if (!response.ok) throw new Error(result.error || 'The tailoring stage was not saved')
      setPhotos([]); setReason(''); retry.current = null
      await onSaved(result.order)
    } catch (failure) { setError(failure instanceof Error ? failure.message : 'Could not update tailoring') }
    finally { setBusy(false); locked.current = false }
  }
  async function addPhotos(files: FileList | null) {
    if (!files?.length) return
    setBusy(true); setError('')
    try {
      if (photos.length + files.length > 4) throw new Error('Use up to four QC photos')
      const images = await Promise.all(Array.from(files).map(file => compressImage(file, 1200, 1200, 0.8)))
      if (images.some(image => image.length > 2_000_000)) throw new Error('Crop the QC image and try again')
      setPhotos(previous => [...previous, ...images])
    } catch (failure) { setError(failure instanceof Error ? failure.message : 'Could not load QC photos') }
    finally { setBusy(false) }
  }
  return <section aria-label={`Tailoring progress ${job.id}`} className="space-y-3 rounded-xl border border-violet-700 bg-violet-950/20 p-3">
    <header className="flex flex-wrap justify-between gap-2"><h4 className="text-sm font-bold text-violet-100">Tailoring progress</h4><span className="rounded-full bg-emerald-900 px-3 py-1 text-xs font-bold text-lime-200">{stage}</span></header>
    <p className="text-xs text-emerald-200">Tailor: {job.tailorName || 'Not assigned'} · Due {job.dueDate || 'not set'}</p>
    {error && <p role="alert" className="rounded-lg bg-red-950 p-2 text-sm text-red-200">{error}</p>}
    {disabled && disabledReason && stage !== 'Delivered' && <p className="rounded-lg bg-amber-950 p-2 text-xs text-amber-200">{disabledReason}</p>}
    {canRescheduleDueDate && stage !== 'Delivered' && <fieldset disabled={disabled || busy || order.status === 'Cancelled'} className="px-delivery-date flex flex-wrap items-end gap-2 rounded-lg border border-sky-800 p-3">
      <label className="min-w-0 flex-1 text-xs">Promised delivery date<input aria-label={`New delivery date ${job.id}`} className={field} type="date" value={dueDate} onChange={event => setDueDate(event.target.value)} /></label>
      <button type="button" className={`${button} bg-sky-950`} disabled={!dueDate || dueDate === job.dueDate} onClick={() => void act('reschedule_due_date')}>{busy ? 'Saving…' : 'Save delivery date'}</button>
    </fieldset>}
    <fieldset disabled={disabled || busy || order.status === 'Cancelled' || stage === 'Delivered'} className="space-y-3">
      {['Taken', 'Assigned', 'Rework'].includes(stage) && <div className="space-y-2"><label className="block text-xs">Assigned tailor<select aria-label={`Assigned tailor ${job.id}`} className={field} value={onList ? tailor : ''} onChange={event => setTailor(event.target.value)}><option value="" disabled>{tailorList ? 'Choose tailor' : 'Loading tailors…'}</option>{tailorList?.tailors.map(name => <option key={name} value={name}>{name}</option>)}</select></label>{tailorListError && <p role="alert" className="text-xs text-red-200">{tailorListError}</p>}{job.tailorName && !tailorList?.tailors.includes(job.tailorName) && tailorList && <p className="text-xs text-amber-200">“{job.tailorName}” is not on the tailor list. Choose the correct tailor.</p>}<button type="button" className={button} disabled={!onList} onClick={() => void act('assign')}>{job.tailorName ? 'Update assigned tailor' : 'Assign tailor'}</button></div>}
      {['Assigned', 'Rework'].includes(stage) && <><p className="text-xs text-emerald-200">Confirm measurements and save job changes before physical handover.</p><button type="button" className={`${button} w-full bg-violet-900`} disabled={!job.measurementsConfirmed || !job.tailorName} onClick={() => { if (confirm('Confirm this job and its material have been handed to the assigned tailor?')) void act('send') }}>Mark sent to tailor</button>
        {!job.tailorName ? <p className="text-xs text-amber-200">Assign a tailor before sending.</p>
          : !job.measurementsConfirmed && <p className="text-xs text-amber-200">To send, open <strong>Measurements</strong> below, enter the measurements, tick “Staff verified values…” and press <strong>Save</strong>.</p>}</>}
      {stage === 'Sent to tailor' && <button type="button" className={`${button} w-full bg-sky-950`} onClick={() => { if (confirm('Confirm this garment has physically returned from the tailor?')) void act('receive') }}>Received from tailor</button>}
      {['Received from tailor', 'Ready'].includes(stage) && <div className="space-y-3">
        <p className="text-xs text-emerald-200">Check fit, stitching and finishing. Passing QC is separate from receiving the garment.</p>
        <label className={`${button} block text-center`}>{stage === 'Ready' ? 'Add delivery evidence photos' : 'Add QC photos'}<input className="sr-only" aria-label={`${stage === 'Ready' ? 'Delivery' : 'QC'} photos ${job.id}`} type="file" accept="image/*" multiple onChange={event => { void addPhotos(event.target.files); event.target.value = '' }} /></label>
        <div className="flex flex-wrap gap-2">{photos.map((photo, index) => <button key={index} type="button" onClick={() => setPhotos(previous => previous.filter((_, position) => position !== index))} aria-label={`Remove QC photo ${index + 1}`}><img src={photo} alt={`QC ${index + 1}`} className="h-20 w-20 rounded-lg object-cover" /></button>)}</div>
        {stage === 'Received from tailor' && <>
        <button type="button" disabled={!photos.length} className={`${button} w-full bg-emerald-900`} onClick={() => void act('qc', true)}>Pass QC</button>
        <label className="block text-xs">Rework reason<textarea aria-label={`Rework reason ${job.id}`} className={field} value={reason} maxLength={1000} onChange={event => setReason(event.target.value)} /></label>
        <button type="button" disabled={!photos.length || !reason.trim()} className={`${button} w-full border-amber-700 text-amber-200`} onClick={() => void act('qc', false)}>QC failed · needs rework</button>
        </>}
      </div>}
      {stage === 'QC' && <><button type="button" className={`${button} w-full bg-emerald-900`} onClick={() => void act('ready')}>Mark ready for delivery</button><label className="block text-xs">Rework reason<textarea aria-label={`Rework reason ${job.id}`} className={field} value={reason} maxLength={1000} onChange={event => setReason(event.target.value)} /></label><button type="button" disabled={!reason.trim()} className={button} onClick={() => void act('rework')}>Send back for rework</button></>}
      {stage === 'Ready' && <><p className="text-xs text-emerald-200">Full bill payment and delivery evidence are required before handover.</p><button type="button" disabled={!photos.length} className={`${button} w-full bg-lime-900`} onClick={() => { if (confirm('Confirm this garment has been handed to the customer?')) void act('deliver') }}>Deliver this garment</button></>}
    </fieldset>
    {!!job.tailoringHistory?.length && <details><summary className="min-h-11 cursor-pointer text-xs text-emerald-200">Handover history · {job.tailoringHistory.length} event(s)</summary><ol className="space-y-2">{job.tailoringHistory.map((event, index) => <li key={index} className="rounded-lg bg-gray-950 p-2 text-xs"><strong>{event.stage || event.action}</strong> · {event.tailorName || ''}<p>    {event.by || event.performedBy || event.actor || ''} · {event.at || event.performedAt || ''}</p>{event.reason && <p>{event.reason}</p>}{!!event.photos?.length && <div className="flex flex-wrap gap-2">{event.photos.map((photo, imageIndex) => <a key={imageIndex} href={photo} target="_blank" rel="noreferrer"><img src={photo} alt={`QC history ${imageIndex + 1}`} className="h-16 w-16 rounded object-cover" /></a>)}</div>}</li>)}</ol></details>}
  </section>
}
