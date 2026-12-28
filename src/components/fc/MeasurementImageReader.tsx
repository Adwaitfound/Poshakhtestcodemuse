'use client'

import React, { useEffect, useRef, useState } from 'react'
import { cropMeasurementImage, fullMeasurementCrop, measurementSuggestions, readMeasurementImage, reviewedMeasurements, rotatedMeasurementImage, validMeasurementCrop, type MeasurementCrop, type MeasurementReviewRow } from '@/lib/measurement-reading'

interface Props {
  photos: string[]
  fields: string[]
  measurements: Record<string, string>
  measurementUnit: 'in' | 'cm'
  instructions: string
  onApply: (measurements: Record<string, string>, unit: 'in' | 'cm' | null, instructions: string) => void
}
const button = 'min-h-11 rounded-lg border border-emerald-700 px-3 py-2 text-sm font-bold text-lime-200 disabled:opacity-40'
const input = 'min-h-11 w-full min-w-0 rounded-lg border border-emerald-700 bg-gray-950 px-3 py-2 text-sm text-white'

export default function MeasurementImageReader(props: Props) {
  const [open, setOpen] = useState(false)
  return <div>
    <button type="button" className={button} disabled={!props.photos.length} onClick={() => setOpen(true)}>Read measurement photo locally</button>
    {!props.photos.length && <p className="text-xs text-emerald-200">Attach a measurement-sheet photo to enable local reading.</p>}
    {open && <Reader {...props} onClose={() => setOpen(false)} />}
  </div>
}

function Reader({ photos, fields, measurements, measurementUnit, instructions, onApply, onClose }: Props & { onClose: () => void }) {
  const [photo, setPhoto] = useState(0)
  const [rotation, setRotation] = useState(0)
  const [crop, setCrop] = useState<MeasurementCrop>({ ...fullMeasurementCrop })
  const [preview, setPreview] = useState('')
  const [rows, setRows] = useState<MeasurementReviewRow[]>([])
  const [text, setText] = useState('')
  const [notes, setNotes] = useState('')
  const [unit, setUnit] = useState<'' | 'in' | 'cm'>('')
  const [overwrite, setOverwrite] = useState(false)
  const [error, setError] = useState('')
  const [status, setStatus] = useState('')
  const [busy, setBusy] = useState(false)
  const [reading, setReading] = useState(false)
  const [hasRead, setHasRead] = useState(false)
  const canvas = useRef<HTMLCanvasElement | null>(null)
  const controller = useRef<AbortController | null>(null)
  const mounted = useRef(true)
  const dialog = useRef<HTMLDivElement>(null)
  useEffect(() => {
    mounted.current = true
    const previousFocus = document.activeElement
    dialog.current?.focus()
    return () => {
      mounted.current = false; controller.current?.abort()
      if (previousFocus instanceof HTMLElement) previousFocus.focus()
    }
  }, [])
  useEffect(() => {
    let active = true
    setBusy(true); setError(''); setPreview(''); canvas.current = null
    void rotatedMeasurementImage(photos[photo], rotation).then(result => {
      if (active) { canvas.current = result; setPreview(result.toDataURL('image/jpeg', 0.9)) }
    }).catch(failure => { if (active) setError(failure instanceof Error ? failure.message : 'Could not open measurement photo') })
      .finally(() => { if (active) setBusy(false) })
    return () => { active = false }
  }, [photos[photo], rotation])

  function parse(value: string) {
    const suggestions = measurementSuggestions(value, fields)
    setRows(suggestions.map(row => ({ ...row, selected: false })))
    setHasRead(true)
    setStatus(suggestions.length ? `${suggestions.length} possible values. Nothing is selected automatically.` : 'No labelled values could be read reliably. Enter corrections below or type measurements manually in the order.')
  }
  async function read() {
    if (!canvas.current) return
    const abort = new AbortController()
    controller.current = abort
    setReading(true); setError(''); setStatus('Loading local OCR…'); setRows([]); setText(''); setHasRead(false)
    const timeout = setTimeout(() => abort.abort(), 120_000)
    try {
      const result = await readMeasurementImage(cropMeasurementImage(canvas.current, crop), message => {
        if (mounted.current && !abort.signal.aborted) setStatus(message)
      }, abort.signal)
      if (mounted.current && !abort.signal.aborted) { setText(result.data.text); parse(result.data.text) }
    } catch (failure) {
      if (mounted.current) {
        const reason = failure instanceof Error ? failure.message : typeof failure === 'string' && failure ? failure : 'The local OCR worker or language files could not be loaded'
        setError(abort.signal.aborted ? 'Reading stopped or timed out. Crop closer, retry, or enter values manually.' : `Local reading failed: ${reason}. Retry or enter values manually.`)
        setStatus('Reading did not complete. Original measurements unchanged.')
      }
    } finally {
      clearTimeout(timeout)
      if (mounted.current) { setReading(false); controller.current = null }
    }
  }
  function apply() {
    setError('')
    try {
      const changes = reviewedMeasurements(rows, measurements, overwrite)
      if (!Object.keys(changes).length && !notes.trim()) throw new Error('Select reviewed measurements or enter design instructions to add')
      if (Object.keys(changes).length && !unit) throw new Error('Explicitly choose inches or centimetres after checking the slip')
      if (Object.keys(changes).length && unit !== measurementUnit && Object.entries(measurements).some(([field, value]) => value.trim() && !Object.hasOwn(changes, field))) throw new Error('Changing units would relabel existing values without conversion. Keep the current unit or explicitly replace every existing measurement with checked values in the new unit.')
      const nextInstructions = [instructions.trim(), notes.trim()].filter(Boolean).join('\n')
      if (nextInstructions.length > 2000) throw new Error('Combined instructions exceed 2000 characters; shorten the added notes')
      onApply({ ...measurements, ...changes }, Object.keys(changes).length ? unit || null : null, nextInstructions)
      onClose()
    } catch (failure) { setError(failure instanceof Error ? failure.message : 'Could not apply reviewed values') }
  }
  function changeRow(index: number, patch: Partial<MeasurementReviewRow>) {
    setRows(previous => previous.map((row, position) => position === index ? { ...row, ...patch } : row))
  }
  function close() {
    controller.current?.abort()
    onClose()
  }
  return <div ref={dialog} tabIndex={-1} role="dialog" aria-modal="true" aria-label="Local measurement photo reader" className="fixed inset-0 z-[70] overflow-y-auto bg-black/95 p-3" onKeyDown={event => {
    event.stopPropagation()
    if (event.key === 'Escape') { event.preventDefault(); close() }
    if (event.key === 'Tab') {
      const controls = Array.from(dialog.current?.querySelectorAll<HTMLElement>('button:not(:disabled),input:not(:disabled),select:not(:disabled),textarea:not(:disabled),[tabindex="0"]') || [])
      const first = controls[0], last = controls[controls.length - 1]
      if (event.shiftKey && (document.activeElement === first || document.activeElement === dialog.current)) { event.preventDefault(); last?.focus() }
      else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus() }
    }
  }}>
    <div className="mx-auto max-w-5xl space-y-4 rounded-xl border border-emerald-700 bg-gray-900 p-4 text-white">
      <header className="flex items-start justify-between gap-3"><h3 className="font-bold">Read measurement slip · local only</h3><button type="button" className={button} onClick={close}>Close reader</button></header>
      <p className="text-sm text-emerald-200">OCR runs in this browser using files served by this app. No image is sent to an AI service. Handwriting, fractions and abbreviations can be wrong: compare every value with the photo. Never infer body measurements from a photo.</p>
      {error && <p role="alert" className="rounded-lg bg-red-950 p-3 text-red-200">{error}</p>}
      <div className="grid gap-4 md:grid-cols-2">
        <section className="space-y-3">
          <fieldset disabled={busy || reading} className="space-y-3">
            <label className="block text-xs">Measurement photo<select aria-label="OCR measurement photo" className={input} value={photo} onChange={event => { setPhoto(Number(event.target.value)); setRotation(0); setCrop({ ...fullMeasurementCrop }); setRows([]); setText(''); setHasRead(false); setStatus('') }}>{photos.map((_, index) => <option key={index} value={index}>Photo {index + 1}</option>)}</select></label>
            <div className="flex gap-2"><button type="button" className={button} onClick={() => { setRotation(value => (value + 270) % 360); setCrop({ ...fullMeasurementCrop }) }}>Rotate left</button><button type="button" className={button} onClick={() => { setRotation(value => (value + 90) % 360); setCrop({ ...fullMeasurementCrop }) }}>Rotate right</button><button type="button" className={button} onClick={() => setCrop({ ...fullMeasurementCrop })}>Reset crop</button></div>
            <div className="relative w-full overflow-hidden rounded-lg bg-white">{preview && <img src={preview} alt="Rotated measurement slip for review" className="block h-auto w-full" />}
              {preview && <div aria-hidden="true" className="pointer-events-none absolute border-2 border-lime-500" style={{ left: `${crop.left}%`, top: `${crop.top}%`, width: `${crop.right - crop.left}%`, height: `${crop.bottom - crop.top}%`, boxShadow: '0 0 0 2000px rgba(0,0,0,0.5)' }} />}
            </div>
            <p className="text-xs">Rotate until upright, then crop to the handwritten measurements. Exclude fabric, phone numbers and printed billing boxes. Use separate reads for different columns.</p>
            <div className="grid grid-cols-2 gap-3">{(['left', 'top', 'right', 'bottom'] as const).map(edge => <label key={edge} className="text-xs capitalize">{edge} crop {crop[edge]}%<input aria-label={`OCR crop ${edge}`} className="block w-full" type="range" min={edge === 'right' ? crop.left + 2 : edge === 'bottom' ? crop.top + 2 : 0} max={edge === 'left' ? crop.right - 2 : edge === 'top' ? crop.bottom - 2 : 100} value={crop[edge]} onChange={event => setCrop(previous => ({ ...previous, [edge]: Number(event.target.value) }))} /></label>)}</div>
            <button type="button" className={button} disabled={!preview || !validMeasurementCrop(crop)} onClick={() => void read()}>Read selected area locally</button>
          </fieldset>
          {(busy || reading || status) && <p role="status" className="text-sm text-amber-200">{busy ? 'Preparing photo…' : status}</p>}
          {reading && <button type="button" className={button} onClick={() => controller.current?.abort()}>Stop reading</button>}
        </section>
        <section className="space-y-3">
          <h4 className="font-bold">Review · no automatic confirmation</h4>
          <fieldset disabled={reading || busy} className="space-y-3">
            <label className="block text-xs">Raw OCR text (editable)<textarea aria-label="Raw measurement OCR text" rows={8} maxLength={12000} className={input} value={text} onChange={event => setText(event.target.value)} placeholder="Recognised text appears here. Correct missed handwriting or enter labelled lines, such as Bust: 36." /></label>
            <button type="button" className={button} onClick={() => parse(text)}>Build suggestions from corrected text</button>
            {hasRead && !rows.length && <p className="text-amber-200 text-sm">No safe field suggestions. Add a reviewed value below; the original photo remains attached.</p>}
            <p className="text-xs text-amber-200">Abbreviations such as L, CF, CB or BN are not mapped automatically. Paired values such as 13/2 are preserved exactly, not converted to a fraction.</p>
            <div className="space-y-3">{rows.map((row, index) => <article key={index} className="space-y-2 rounded-lg border border-emerald-800 p-2">
              <p className="break-words text-xs text-emerald-200">Source: {row.source || 'Manual correction'}</p>
              <label className="flex min-h-11 items-center gap-2 text-sm"><input aria-label={`Use OCR suggestion ${index + 1}`} type="checkbox" checked={row.selected} onChange={event => changeRow(index, { selected: event.target.checked })} />Use this reviewed value · unconfirmed</label>
              <label className="block text-xs">Map to field<input aria-label={`OCR field ${index + 1}`} className={input} list="measurement-ocr-fields" maxLength={80} value={row.field} placeholder="Choose or type the exact measurement label" onChange={event => changeRow(index, { field: event.target.value })} /></label>
              <label className="block text-xs">Value<input aria-label={`OCR value ${index + 1}`} className={input} maxLength={40} value={row.value} onChange={event => changeRow(index, { value: event.target.value })} /></label>
              {measurements[row.field]?.trim() && <p className="text-xs text-amber-200">Existing value: {measurements[row.field]}. Replacement requires explicit permission below.</p>}
            </article>)}</div>
            <datalist id="measurement-ocr-fields">{Array.from(new Set([...fields, ...Object.keys(measurements)])).map(field => <option key={field} value={field} />)}</datalist>
            <button type="button" className={button} onClick={() => setRows(previous => [...previous, { source: '', field: '', value: '', selected: false }])}>Add a corrected measurement</button>
            <label className="block text-xs">Units checked on slip (current job: {measurementUnit === 'cm' ? 'centimetres' : 'inches'})<select aria-label="Reviewed OCR measurement units" className={input} value={unit} onChange={event => setUnit(event.target.value === 'in' ? 'in' : event.target.value === 'cm' ? 'cm' : '')}><option value="">Choose units explicitly...</option><option value="in">Inches</option><option value="cm">Centimetres</option></select></label>
            <label className="flex min-h-11 items-center gap-2 text-sm"><input type="checkbox" checked={overwrite} onChange={event => setOverwrite(event.target.checked)} />Allow selected values to replace existing measurements</label>
            <label className="block text-xs">Reviewed design instructions to append<textarea aria-label="Reviewed OCR design instructions" className={input} maxLength={2000} value={notes} onChange={event => setNotes(event.target.value)} placeholder="Copy only verified instructions from the raw text or sketch. Do not copy customer contact or billing details." /></label>
            <button type="button" className={button} onClick={apply}>Apply selected values as unconfirmed</button>
          </fieldset>
        </section>
      </div>
    </div>
  </div>
}
