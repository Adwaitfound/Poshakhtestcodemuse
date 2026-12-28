'use client'

import React, { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { A4_RATIO, eraseMeasurementStrokes, garmentOutline, landscapeMeasurementBook, layeredMeasurementBook, newMeasurementBook, snapMeasurementStroke, transformMeasurementSelection, validateMeasurementBook, type BookPoint, type BookSelection, type BookStroke, type MeasurementBook } from '@/lib/measurement-book'
import { openDrawingPrintView, type DrawingCopy, type DrawingPrintFormat, type DrawingReference, type DrawingSheetDetails } from '@/lib/drawing-copy-print'
import { compressImage } from '@/lib/utils'
export type { DrawingCopy } from '@/lib/drawing-copy-print'

const button = 'drawing-book-control min-h-11 rounded-lg border border-emerald-700 px-3 py-2 text-sm font-bold text-lime-200 disabled:opacity-40'
const iconButton = 'drawing-book-icon flex h-11 w-8 shrink-0 min-[380px]:w-9 sm:w-11 items-center justify-center rounded-lg disabled:opacity-35'
const icons = {
  close: 'M6 6l12 12M18 6 6 18',
  actions: 'M14.7 6.3a4 4 0 0 0-5.4 5.1L4 16.7 7.3 20l5.3-5.3a4 4 0 0 0 5.1-5.4l-2.6 2.6-2.4-.6-.6-2.4z',
  select: 'M5 3l13 7.5-5.6 1.4L10 18z',
  move: 'M12 3v18M3 12h18M12 3 9.5 5.5M12 3l2.5 2.5M12 21l-2.5-2.5M12 21l2.5-2.5M3 12l2.5-2.5M3 12l2.5 2.5M21 12l-2.5-2.5M21 12l-2.5 2.5',
  pen: 'M4 20c2.2 0 4-1 4-3a2 2 0 0 0-4 0c0 1.4-.7 2.2-1 3zM8.8 15.2 19.4 4.6a1.6 1.6 0 0 0-2.2-2.2L6.6 13',
  erase: 'M8 20h12M4.5 15.5l9-9 6 6-7.5 7.5H8.5zM9 11l5 5',
  layers: 'M12 4l8 4-8 4-8-4zM4 12l8 4 8-4M4 16l8 4 8-4',
  undo: 'M9 6 4 11l5 5M4 11h10a5 5 0 0 1 0 10h-3',
  redo: 'M15 6l5 5-5 5M20 11H10a5 5 0 0 0 0 10h3',
  image: 'M4 5h16v14H4zM4 16l5-5 4 4 2-2 5 5M15.5 9.5a1.5 1.5 0 1 0 0-.01',
  recentre: 'M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5M12 9.5a2.5 2.5 0 1 0 0 5 2.5 2.5 0 0 0 0-5',
  turn: 'M7 4h10v16H7zM20 8a8 8 0 0 0-3-4M17 4h3v3',
}
const Icon = ({ name }: { name: keyof typeof icons }) => <svg aria-hidden="true" viewBox="0 0 24 24" className="h-6 w-6" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round"><path d={icons[name]} /></svg>
const palette = ['#111827', '#ffffff', '#6b7280', '#dc2626', '#ea580c', '#ca8a04', '#16a34a', '#2563eb', '#7c3aed', '#db2777']
type Reference = DrawingReference
const IMAGE_SOURCE_LIMIT = 700000

// Measures a photo and re-encodes oversized embedded photos so they fit the drawing size limits.
function prepareImage(src: string): Promise<{ src: string; aspect?: number }> {
  if (typeof Image === 'undefined') return Promise.resolve({ src })
  return new Promise(resolve => {
    const image = new Image()
    const timer = setTimeout(() => resolve({ src }), 8000)
    image.onload = () => {
      clearTimeout(timer)
      const { naturalWidth: width, naturalHeight: height } = image
      const aspect = width > 0 && height > 0 ? width / height : undefined
      if (!src.startsWith('data:') || src.length <= IMAGE_SOURCE_LIMIT || !aspect) { resolve({ src, aspect }); return }
      try {
        const scale = Math.min(1, 1000 / Math.max(width, height))
        const canvas = document.createElement('canvas')
        canvas.width = Math.max(1, Math.round(width * scale)); canvas.height = Math.max(1, Math.round(height * scale))
        const context = canvas.getContext('2d')
        if (!context) { resolve({ src, aspect }); return }
        context.fillStyle = '#ffffff'; context.fillRect(0, 0, canvas.width, canvas.height)
        context.drawImage(image, 0, 0, canvas.width, canvas.height)
        let quality = 0.75, smaller = canvas.toDataURL('image/jpeg', quality)
        while (smaller.length > IMAGE_SOURCE_LIMIT && quality > 0.35) { quality -= 0.15; smaller = canvas.toDataURL('image/jpeg', quality) }
        resolve({ src: smaller, aspect })
      } catch { resolve({ src, aspect }) }
    }
    image.onerror = () => { clearTimeout(timer); resolve({ src }) }
    image.src = src
  })
}
type SheetDetails = DrawingSheetDetails

export default function MeasurementDrawing({ value, references, details, onSave, readOnly = false, trigger, triggerClassName }: {
  value?: MeasurementBook; references: Reference[]; details?: SheetDetails; onSave?: (book: MeasurementBook) => void; readOnly?: boolean
  trigger?: React.ReactNode; triggerClassName?: string
}) {
  const [open, setOpen] = useState(false)
  const [checking, setChecking] = useState(false)
  const [openError, setOpenError] = useState('')
  const [advancedReady, setAdvancedReady] = useState(false)
  async function openEditor() {
    if (readOnly) { setOpen(true); return }
    setChecking(true); setOpenError('')
    try {
      const response = await fetch('/api/fc/measurement-book', { credentials: 'include', cache: 'no-store' })
      if (!response.ok) throw new Error('Editable drawing setup is not ready. Contact an administrator before using it.')
      const readiness: { advancedReady?: boolean } = await response.json()
      if (value?.version === 2 && readiness.advancedReady !== true) throw new Error('Advanced drawing setup is not ready. Contact an administrator before editing this page.')
      setAdvancedReady(readiness.advancedReady === true)
      setOpen(true)
    } catch (failure) { setOpenError(failure instanceof Error ? failure.message : 'Could not check drawing setup.') }
    finally { setChecking(false) }
  }
  return <>
    <button type="button" className={triggerClassName || button} disabled={checking} onClick={() => { void openEditor() }}>{checking ? 'Checking drawing setup…' : trigger ?? (readOnly ? 'View drawing book' : value ? 'Edit drawing book' : 'Add drawing')}</button>
    {openError && <p role="alert" className="text-sm text-red-200">{openError}</p>}
    {open && <DrawingDialog value={value} references={references} details={details} onSave={onSave} readOnly={readOnly} advancedReady={advancedReady} onClose={() => setOpen(false)} />}
  </>
}

export function DrawingDialog({ value, references, details, onSave, readOnly, onClose, advancedReady = false, initialCopy = 'tailor', initialPreview = false }: {
  value?: MeasurementBook; references: Reference[]; details?: SheetDetails; onSave?: (book: MeasurementBook) => void; readOnly: boolean; onClose: () => void; advancedReady?: boolean; initialCopy?: DrawingCopy; initialPreview?: boolean
}) {
  const [book, setBook] = useState(() => value ? landscapeMeasurementBook(value) : newMeasurementBook())
  const [color, setColor] = useState('#111827')
  const [width, setWidth] = useState(4)
  const [opacity, setOpacity] = useState(100)
  const [eraserWidth, setEraserWidth] = useState(24)
  const [tool, setTool] = useState<'pen' | 'erase' | 'move' | 'select' | 'pan'>('pen')
  const [pencilOnly, setPencilOnly] = useState(false)
  const [zoom, setZoom] = useState(100)
  const [rotation, setRotation] = useState(0)
  const [viewRequest, setViewRequest] = useState(0)
  const [selected, setSelected] = useState(0)
  const [selection, setSelection] = useState<BookSelection | null>(null)
  const [layerId, setLayerId] = useState(value?.layers?.[0]?.id || 'layer-1')
  const [textValue, setTextValue] = useState('')
  const [shapeHint, setShapeHint] = useState('')
  const [copy, setCopy] = useState<DrawingCopy>(initialCopy)
  const [format, setFormat] = useState<DrawingPrintFormat>('landscape')
  const [error, setError] = useState('')
  const [imageLoading, setImageLoading] = useState(false)
  const [panel, setPanel] = useState<'actions' | 'layers' | 'colours' | 'images' | null>(null)
  const [stageSize, setStageSize] = useState<{ width: number; height: number } | null>(null)
  const [active, setActive] = useState<BookStroke | null>(null)
  const [undo, setUndo] = useState<MeasurementBook[]>([])
  const [redo, setRedo] = useState<MeasurementBook[]>([])
  const dialog = useRef<HTMLDivElement>(null)
  const previewFrame = useRef<HTMLIFrameElement>(null)
  const [previewOpen, setPreviewOpen] = useState(initialPreview)
  const [previewError, setPreviewError] = useState('')
  const current = useRef<BookStroke | null>(null)
  const activePointer = useRef<number | null>(null)
  const activePointerType = useRef('')
  const dragging = useRef<{ selection: BookSelection; start: BookPoint; original: MeasurementBook; latest: MeasurementBook } | null>(null)
  const erasing = useRef<{ original: MeasurementBook; latest: MeasurementBook; last: BookPoint } | null>(null)
  const shapeTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const strokeFrame = useRef<number | null>(null)
  const unsnapped = useRef<BookStroke | null>(null)
  const initial = useRef(JSON.stringify(value ? landscapeMeasurementBook(value) : newMeasurementBook()))
  const page = useRef<SVGSVGElement>(null)
  const viewport = useRef<HTMLDivElement>(null)
  const stage = useRef<HTMLDivElement>(null)
  const centreView = useRef(true)
  const pageBox = useRef({ width: 0, height: 0 })
  const panning = useRef<{ pointerId: number; x: number; y: number; left: number; top: number } | null>(null)
  const touches = useRef(new Map<number, { x: number; y: number }>())
  const touchGesture = useRef(false)
  const pencilOnlyRef = useRef(false)
  const multiTap = useRef<{ started: number; count: number; moved: boolean; starts: Map<number, { x: number; y: number }> } | null>(null)
  const pinch = useRef<{ ids: [number, number]; distance: number; zoom: number; rotation: number; angle: number; anchorX: number; anchorY: number; x: number; y: number } | null>(null)
  const pendingPinch = useRef<{ anchorX: number; anchorY: number; x: number; y: number } | null>(null)
  const latestBook = useRef(book)
  latestBook.current = book
  const mounted = useRef(true)
  const imageWait = useRef<(() => void) | null>(null)
  const invalid = !validateMeasurementBook(book)
  // Render the full printable copy inside the app so staff can check every page before printing.
  useEffect(() => {
    if (!previewOpen) return
    const frame = previewFrame.current
    const view = frame?.contentWindow
    if (!frame || !view || !page.current) { setPreviewError('Preview is not ready. Close it and try again.'); return }
    try {
      view.document.head.replaceChildren(); view.document.body.replaceChildren()
      openDrawingPrintView({ view, page: page.current, book, references, details, copy, format: copy === 'tailor' ? format : 'landscape', logoUrl: new URL('/drawing-copy-logo.png', window.location.origin).href, preview: true })
      const fit = () => {
        const sheet = view.document.querySelector<HTMLElement>('.sheet')
        view.document.body.style.zoom = ''
        if (sheet) view.document.body.style.zoom = String(Math.min(1, (frame.clientWidth - 16) / sheet.offsetWidth))
      }
      fit(); setPreviewError('')
      window.addEventListener('resize', fit)
      return () => window.removeEventListener('resize', fit)
    } catch (failure) { setPreviewError(failure instanceof Error ? `Could not prepare drawing copy: ${failure.message}` : 'Could not prepare drawing copy.') }
  }, [previewOpen, copy, format, book, references, details])
  useEffect(() => {
    mounted.current = true
    const previous = document.activeElement
    dialog.current?.focus()
    return () => { mounted.current = false; if (shapeTimer.current) clearTimeout(shapeTimer.current); if (strokeFrame.current !== null) window.cancelAnimationFrame(strokeFrame.current); imageWait.current?.(); imageWait.current = null; if (previous instanceof HTMLElement) previous.focus() }
  }, [])
  useEffect(() => {
    const container = viewport.current
    if (!container) return
    const preventNativeGesture = (event: Event) => event.preventDefault()
    // React's touch listeners are passive; Safari needs a native listener to suppress selection and zoom.
    const events = ['touchstart', 'touchmove', 'gesturestart', 'gesturechange', 'selectstart']
    for (const name of events) container.addEventListener(name, preventNativeGesture, { passive: false })
    return () => { for (const name of events) container.removeEventListener(name, preventNativeGesture) }
  }, [])
  function positionPinch(position: { anchorX: number; anchorY: number; x: number; y: number }) {
    if (!page.current || !viewport.current) return
    const geometry = pageGeometry(page.current)
    if (!geometry) return
    const x = (position.anchorX - 0.5) * geometry.width, y = (position.anchorY - 0.5) * geometry.height
    viewport.current.scrollLeft += geometry.x + geometry.cos * x - geometry.sin * y - position.x
    viewport.current.scrollTop += geometry.y + geometry.sin * x + geometry.cos * y - position.y
  }
  function keepPageInView() {
    const container = viewport.current, canvas = page.current
    if (!container || !canvas || !container.clientWidth || !container.clientHeight) return
    const bounds = container.getBoundingClientRect(), drawing = canvas.getBoundingClientRect()
    const adjustment = (start: number, end: number, viewStart: number, viewEnd: number) => {
      if (end - start <= viewEnd - viewStart) return (start + end - viewStart - viewEnd) / 2
      if (start > viewStart) return start - viewStart
      if (end < viewEnd) return end - viewEnd
      return 0
    }
    const x = adjustment(drawing.left, drawing.right, bounds.left, bounds.right)
    const y = adjustment(drawing.top, drawing.bottom, bounds.top, bounds.bottom)
    if (Math.abs(x) > 0.5) container.scrollLeft += x
    if (Math.abs(y) > 0.5) container.scrollTop += y
  }
  useLayoutEffect(() => {
    if (pendingPinch.current) { positionPinch(pendingPinch.current); pendingPinch.current = null }
    if (centreView.current && stageSize && viewport.current) {
      viewport.current.scrollLeft = pageBox.current.width / 2
      viewport.current.scrollTop = pageBox.current.height / 2
      centreView.current = false
    }
    keepPageInView()
  }, [zoom, rotation, stageSize, viewRequest])
  useLayoutEffect(() => {
    const container = stage.current
    if (!container) return
    const measure = () => {
      const { clientWidth: width, clientHeight: height } = container
      if (width > 0 && height > 0) setStageSize(previous => { if (previous?.width === width && previous.height === height) return previous; centreView.current = true; return { width, height } })
    }
    measure()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(measure)
    observer.observe(container)
    return () => observer.disconnect()
  }, [])
  function commit(next: MeasurementBook, previous = book) {
    if (!validateMeasurementBook(next)) { setError('Page is too large or contains an unsupported image. Remove content and try again.'); return }
    latestBook.current = next
    setError(''); setUndo(history => [...history.slice(-19), previous]); setRedo([]); setBook(next)
  }
  const activeLayer = book.layers?.find(layer => layer.id === layerId) || book.layers?.[0]
  function advancedBook(): MeasurementBook | null {
    if (!advancedReady) { setError('Advanced drawing setup is not ready. Contact an administrator.'); return null }
    return layeredMeasurementBook(book)
  }
  function enableLayers() {
    const next = advancedBook()
    if (next && book.version !== 2) { commit(next); setLayerId(next.layers![0].id) }
  }
  function addText() {
    if (!textValue.trim() || /[\r\n]/.test(textValue)) { setError('Enter a single line of text first.'); return }
    const next = advancedBook()
    if (!next) return
    const layer = next.layers?.find(item => item.id === layerId) || next.layers?.[0]
    if (!layer?.visible) { setError('Choose a visible layer before adding text.'); return }
    const texts = [...(next.texts || []), { text: textValue.trim(), x: 100, y: 120, size: 40, color, rotation: 0, layerId: layer.id }]
    const updated = { ...next, texts }
    if (!validateMeasurementBook(updated)) { setError('Cannot add this text. Use up to 100 text items of 200 characters each.'); return }
    commit(updated); setSelection({ kind: 'text', index: texts.length - 1 }); setTool('select'); setTextValue(textValue.trim())
  }
  function addGarmentOutline() {
    if (book.version === 2 && !activeLayer?.visible) { setError('Choose a visible layer before adding an outline.'); return }
    const strokes = garmentOutline(details?.type || '').strokes.map(stroke => ({ ...stroke, ...(activeLayer ? { layerId: activeLayer.id } : {}) }))
    const next = { ...book, strokes: [...book.strokes, ...strokes] }
    if (!validateMeasurementBook(next)) { setError('Cannot add the outline: this drawing has reached its size limit.'); return }
    commit(next); setTool('pen'); setPanel(null)
  }
  function transformSelection(scale: number, degrees: number) {
    if (!selection) return
    const source = selection.kind === 'image' && book.version === 1 ? advancedBook() : book
    if (!source) return
    const next = transformMeasurementSelection(source, selection, scale, degrees)
    if (!next) { setError('Cannot transform this item beyond the page or size limits.'); return }
    commit(next)
  }
  function addImage(src: string, label: string, previous = book, aspect?: number) {
    const layer = previous.version === 2 ? previous.layers?.find(item => item.id === layerId) || previous.layers?.[0] : undefined
    if (previous.version === 2 && !layer?.visible) { setError('Choose a visible layer before adding an image.'); return }
    if (previous.images.length >= 4) { setError('You can add up to four images per page. Remove one first.'); return }
    // Page units are 1/1000 of the page width and height, so convert the photo shape to keep it undistorted.
    let width = 400, height = 400
    if (aspect) {
      height = 600; width = Math.round(height * aspect / A4_RATIO)
      if (width > 600) { width = 600; height = Math.round(width * A4_RATIO / aspect) }
      width = Math.max(20, width); height = Math.max(20, height)
    }
    const next = { ...previous, images: [...previous.images, { src, label, x: Math.round((1000 - width) / 2), y: Math.round((1000 - height) / 2), width, height, ...(layer ? { layerId: layer.id } : {}) }] }
    if (!validateMeasurementBook(next)) { setError(src.length > 1000000 ? 'This photo is too large to place. Try a smaller photo.' : 'Cannot add this image: this page has reached its size limit or the photo format is not supported.'); return }
    commit(next, previous)
    setSelected(next.images.length - 1); setSelection({ kind: 'image', index: next.images.length - 1 }); setTool('select'); setPanel(null)
  }
  async function placeImage(load: () => Promise<string>, label: string) {
    if (latestBook.current.images.length >= 4) { setError('You can add up to four images per page. Remove one first.'); return }
    setImageLoading(true); setError('')
    try {
      const prepared = await prepareImage(await load())
      if (current.current || erasing.current || dragging.current) await new Promise<void>(resolve => { imageWait.current = resolve })
      if (mounted.current) addImage(prepared.src, label, latestBook.current, prepared.aspect)
    } catch (failure) {
      if (mounted.current) setError(failure instanceof Error ? `Could not add image: ${failure.message}` : 'Could not add image.')
    } finally { if (mounted.current) setImageLoading(false) }
  }
  function uploadImage(file: File) {
    if (!file.type.startsWith('image/') && !/\.(jpe?g|png|webp|heic|heif)$/i.test(file.name || '')) { setError('Choose an image file.'); return }
    return placeImage(() => compressImage(file, 1000, 1000, 0.75), 'uploaded image')
  }
  function recentre(turn = 0) {
    const upright = Math.round(rotation / 90) * 90 + turn
    centreView.current = true
    setZoom(100); setRotation(((upright % 360) + 540) % 360 - 180); setViewRequest(value => value + 1)
  }
  function pageGeometry(canvas: SVGSVGElement) {
    const bounds = canvas.getBoundingClientRect()
    const angle = rotation * Math.PI / 180, cos = Math.cos(angle), sin = Math.sin(angle)
    // Use the rendered CSS page rather than an SVG matrix that may lag behind scrolling or rotation.
    const width = bounds.width / (Math.abs(cos) + Math.abs(sin) / A4_RATIO)
    if (!Number.isFinite(width) || width <= 0 || bounds.height <= 0) {
      setError('Cannot locate the drawing page. Reopen it and try again.')
      return null
    }
    return { x: bounds.left + bounds.width / 2, y: bounds.top + bounds.height / 2, width, height: width / A4_RATIO, cos, sin }
  }
  function pagePosition(canvas: SVGSVGElement, x: number, y: number): [number, number] | null {
    const geometry = pageGeometry(canvas)
    if (!geometry) return null
    const dx = x - geometry.x, dy = y - geometry.y
    return [0.5 + (geometry.cos * dx + geometry.sin * dy) / geometry.width, 0.5 + (-geometry.sin * dx + geometry.cos * dy) / geometry.height]
  }
  function onPage(position: { clientX: number; clientY: number }) {
    const coords = page.current && pagePosition(page.current, position.clientX, position.clientY)
    return !!coords && coords[0] >= -0.01 && coords[0] <= 1.01 && coords[1] >= -0.01 && coords[1] <= 1.01
  }
  function point(position: { clientX: number; clientY: number }): BookPoint | null {
    if (!page.current) return null
    const coords = pagePosition(page.current, position.clientX, position.clientY)
    if (!coords) return null
    return [Math.round(Math.max(0, Math.min(1000, coords[0] * 1000))), Math.round(Math.max(0, Math.min(1000, coords[1] * 1000)))]
  }
  function close() {
    if (!readOnly && (imageLoading || current.current || dragging.current || erasing.current || JSON.stringify(book) !== initial.current) && !confirm('Discard unsaved drawing changes?')) return
    onClose()
  }
  function releaseImage() {
    imageWait.current?.()
    imageWait.current = null
  }
  function cancelStrokeFrame() {
    if (strokeFrame.current !== null) { window.cancelAnimationFrame(strokeFrame.current); strokeFrame.current = null }
  }
  function scheduleShape() {
    if (shapeTimer.current) clearTimeout(shapeTimer.current)
    shapeTimer.current = setTimeout(() => {
      if (!current.current) return
      const snapped = snapMeasurementStroke(current.current)
      if (snapped !== current.current) {
        unsnapped.current = current.current
        current.current = snapped; setActive(snapped); setShapeHint('Shape refined')
      }
    }, 650)
  }
  function finish() {
    if (shapeTimer.current) { clearTimeout(shapeTimer.current); shapeTimer.current = null }
    cancelStrokeFrame()
    unsnapped.current = null; setShapeHint('')
    if (erasing.current) {
      const { original, latest } = erasing.current
      erasing.current = null
      latestBook.current = latest
      if (JSON.stringify(original) !== JSON.stringify(latest)) {
        setUndo(previous => [...previous.slice(-19), original]); setRedo([]); setBook(latest)
      }
      releaseImage()
      return
    }
    if (dragging.current) {
      const { original, latest } = dragging.current
      dragging.current = null
      latestBook.current = latest
      if (JSON.stringify(original) !== JSON.stringify(latest)) {
        setUndo(previous => [...previous.slice(-19), original]); setRedo([]); setBook(latest)
      }
      releaseImage()
      return
    }
    if (!current.current) return
    const stroke = current.current
    current.current = null; setActive(null)
    commit({ ...latestBook.current, strokes: [...latestBook.current.strokes, stroke] }, latestBook.current)
    releaseImage()
  }
  function abandonActive() {
    if (erasing.current) { latestBook.current = erasing.current.original; setBook(erasing.current.original) }
    if (dragging.current) { latestBook.current = dragging.current.original; setBook(dragging.current.original) }
    if (shapeTimer.current) { clearTimeout(shapeTimer.current); shapeTimer.current = null }
    cancelStrokeFrame()
    unsnapped.current = null; setShapeHint('')
    erasing.current = null; dragging.current = null; current.current = null; setActive(null)
    releaseImage()
    activePointer.current = null; activePointerType.current = ''; panning.current = null
  }
  function setPencilMode(enabled: boolean) {
    if (activePointerType.current === 'touch' || touchGesture.current || panning.current) abandonActive()
    touches.current.clear(); multiTap.current = null; pinch.current = null; pendingPinch.current = null; touchGesture.current = false
    pencilOnlyRef.current = enabled
    setPencilOnly(enabled)
  }
  function finishPointer(event: React.PointerEvent<HTMLDivElement>) {
    if (touches.current.delete(event.pointerId) && touchGesture.current) {
      pinch.current = null
      if (event.type !== 'pointerup' && multiTap.current) multiTap.current.moved = true
      if (!touches.current.size) {
        const tap = multiTap.current
        touchGesture.current = false
        multiTap.current = null
        if (!readOnly && tap && !tap.moved && event.timeStamp - tap.started <= 250) {
          if (tap.count === 2) undoDrawing()
          else if (tap.count === 3) redoDrawing()
        }
      }
      return
    }
    if (!touches.current.size) multiTap.current = null
    if (panning.current?.pointerId === event.pointerId) panning.current = null
    else if (activePointer.current === event.pointerId) { activePointer.current = null; activePointerType.current = ''; finish() }
  }
  function undoDrawing() {
    if (!undo.length || current.current || dragging.current || erasing.current) return
    const previous = undo[undo.length - 1]
    latestBook.current = previous; setRedo([...redo, book]); setBook(previous); setUndo(undo.slice(0, -1)); setSelection(null)
  }
  function redoDrawing() {
    if (!redo.length || current.current || dragging.current || erasing.current) return
    const next = redo[redo.length - 1]
    latestBook.current = next; setUndo([...undo, book]); setBook(next); setRedo(redo.slice(0, -1)); setSelection(null)
  }
  function save() {
    if (imageLoading) { setError('Wait for the image to finish loading before saving.'); return }
    if (current.current || dragging.current || erasing.current) { setError('Finish drawing before saving.'); return }
    if (invalid) { setError('This drawing could not be validated.'); return }
    try { onSave?.(book); onClose() }
    catch (failure) { setError(failure instanceof Error ? failure.message : 'Could not save drawing.') }
  }
  function print() {
    if (current.current || dragging.current || erasing.current) { setError('Finish editing before printing.'); return }
    if (!page.current) { setError('Drawing is not ready. Reopen it and try again.'); return }
    const view = window.open('', '_blank')
    if (!view) { setError('Print view was blocked. Allow pop-ups and try again.'); return }
    try {
      openDrawingPrintView({ view, page: page.current, book, references, details, copy, format: copy === 'tailor' ? format : 'landscape', logoUrl: new URL('/drawing-copy-logo.png', window.location.origin).href })
    } catch (failure) {
      view.close()
      setError(failure instanceof Error ? `Could not prepare drawing copy: ${failure.message}` : 'Could not prepare drawing copy.')
    }
  }
  const image = book.images[selected]
  const displayLayers = book.version === 2 ? (book.layers || []).filter(layer => layer.visible) : [{ id: undefined, visible: true }]
  const selectedStroke = selection?.kind === 'stroke' ? book.strokes[selection.index] : undefined
  const selectedImage = selection?.kind === 'image' ? book.images[selection.index] : undefined
  const selectedText = selection?.kind === 'text' ? book.texts?.[selection.index] : undefined
  const radians = rotation * Math.PI / 180
  const boxWidth = Math.abs(Math.cos(radians)) + Math.abs(Math.sin(radians)) / A4_RATIO
  const boxHeight = Math.abs(Math.sin(radians)) + Math.abs(Math.cos(radians)) / A4_RATIO
  // Largest page that fits the workspace; leave room for the side rail on tablets and desktops.
  const sideInset = !readOnly && stageSize && stageSize.width >= 640 ? 60 : 8
  const fit = stageSize ? Math.max(1, Math.min((stageSize.width - sideInset * 2) / boxWidth, (stageSize.height - 16) / boxHeight)) : 0
  pageBox.current = { width: fit * boxWidth * zoom / 100, height: fit * boxHeight * zoom / 100 }
  return <div ref={dialog} role="dialog" aria-modal="true" aria-label="Measurement drawing book" tabIndex={-1}
    className="drawing-book-editor fixed inset-0 z-[80] flex select-none flex-col overflow-hidden text-white [&_input]:select-text [&_textarea]:select-text" style={{ WebkitUserSelect: 'none', WebkitTouchCallout: 'none', paddingTop: 'env(safe-area-inset-top)', paddingBottom: 'env(safe-area-inset-bottom)', paddingLeft: 'env(safe-area-inset-left)', paddingRight: 'env(safe-area-inset-right)' }} onPointerDownCapture={event => {
      if (event.pointerType === 'touch' && activePointerType.current === 'pen') { event.preventDefault(); event.stopPropagation() }
    }} onKeyDown={event => {
      event.stopPropagation()
      if (event.key === 'Escape') { event.preventDefault(); close() }
      if (event.key === 'Tab') {
        const controls = Array.from(dialog.current?.querySelectorAll<HTMLElement>('button:not(:disabled),select:not(:disabled),input:not(:disabled),summary') || []).filter(control => control.getClientRects().length > 0)
        if (!controls.length) return
        if (event.shiftKey && (document.activeElement === controls[0] || document.activeElement === dialog.current)) { event.preventDefault(); controls[controls.length - 1].focus() }
        else if (!event.shiftKey && document.activeElement === controls[controls.length - 1]) { event.preventDefault(); controls[0].focus() }
      }
    }}>
    <div className="drawing-book-bar flex h-14 shrink-0 items-center overflow-x-auto px-1 sm:gap-0.5 sm:px-2">
      <h3 className="sr-only">Design &amp; measurement book</h3>
      <button type="button" title={readOnly ? 'Close' : 'Cancel'} className={iconButton} onClick={close}><Icon name="close" /><span className="sr-only">{readOnly ? 'Close' : 'Cancel'}</span></button>
      <button type="button" title="Actions" className={iconButton} aria-pressed={panel === 'actions'} aria-expanded={panel === 'actions'} aria-controls="drawing-options" onClick={() => setPanel(open => open === 'actions' ? null : 'actions')}><Icon name="actions" /><span className="sr-only">{panel === 'actions' ? 'Close tools' : 'More tools'}</span></button>
      {!readOnly && <>
        <button type="button" title="Select item" aria-pressed={tool === 'select'} className={iconButton} onClick={() => setTool('select')}><Icon name="select" /><span className="sr-only">Select item</span></button>
        <button type="button" title="Move image" aria-pressed={tool === 'move'} className={iconButton} onClick={() => setTool('move')}><Icon name="move" /><span className="sr-only">Move image</span></button>
      </>}
      <div className="min-w-2 flex-1" />
      {!readOnly && <>
        <div role="group" aria-label="Drawing tools" className="flex shrink-0 sm:gap-0.5">
          {([['pen', 'Pen'], ['erase', 'Eraser']] as const).map(([name, label]) => <button key={name} type="button" title={label} aria-pressed={tool === name} className={iconButton} onClick={() => setTool(name)}><Icon name={name} /><span className="sr-only">{label}</span></button>)}
        </div>
        <button type="button" title="Insert photo" className={iconButton} aria-pressed={panel === 'images'} aria-expanded={panel === 'images'} aria-controls="drawing-images" onClick={() => setPanel(open => open === 'images' ? null : 'images')}><Icon name="image" /><span className="sr-only">Photos</span></button>
        <button type="button" title="Layers" className={iconButton} aria-pressed={panel === 'layers'} aria-expanded={panel === 'layers'} aria-controls="drawing-layers" onClick={() => setPanel(open => open === 'layers' ? null : 'layers')}><Icon name="layers" /><span className="sr-only">Layers</span></button>
        <button type="button" title="Colours" className={iconButton} aria-pressed={panel === 'colours'} aria-expanded={panel === 'colours'} aria-controls="drawing-colours" onClick={() => setPanel(open => open === 'colours' ? null : 'colours')}><span aria-hidden="true" className="h-7 w-7 rounded-full border-2 border-white shadow" style={{ backgroundColor: color }} /><span className="sr-only">Colours</span></button>
        <button type="button" aria-label="Save drawing to job" className="drawing-book-save ml-1 flex min-h-10 min-w-10 shrink-0 items-center justify-center rounded-full text-sm font-bold sm:px-4" onClick={save}><svg aria-hidden="true" viewBox="0 0 24 24" className="h-5 w-5 sm:hidden" fill="none" stroke="currentColor" strokeWidth={2.4} strokeLinecap="round" strokeLinejoin="round"><path d="M5 12.5l4.5 4.5L19 7.5" /></svg><span className="hidden sm:inline">Save</span></button>
      </>}
    </div>
    {!readOnly && <div id="drawing-colours" aria-label="Drawing colours" hidden={panel !== 'colours'} className="drawing-book-panel absolute right-2 z-10 w-[min(20rem,calc(100%-1rem))] space-y-3 rounded-xl border p-3 shadow-xl" style={{ top: 'calc(env(safe-area-inset-top) + 3.75rem)' }}>
      <p className="text-sm font-bold">Colours</p>
      <div role="group" aria-label="Pen colours" className="grid grid-cols-5 gap-2">{palette.map(value => <button key={value} type="button" aria-label={`Pen colour ${value}`} aria-pressed={color === value} onClick={() => { setColor(value); setTool('pen') }} className={`h-11 w-11 rounded-full border-2 ${color === value ? 'border-sky-400 ring-2 ring-white' : 'border-neutral-600'}`} style={{ backgroundColor: value }} />)}</div>
      <label className="flex items-center gap-2 text-xs">Custom colour <input aria-label="Drawing pen colour" type="color" value={color} onChange={event => { setColor(event.target.value); setTool('pen') }} className="h-10 w-14" /></label>
    </div>}
    {!readOnly && <div id="drawing-layers" aria-label="Drawing layers" hidden={panel !== 'layers'} className="drawing-book-panel absolute right-2 z-10 max-h-[75%] w-[min(22rem,calc(100%-1rem))] overflow-y-auto rounded-xl border p-3 text-sm shadow-xl" style={{ top: 'calc(env(safe-area-inset-top) + 3.75rem)' }}>
      <p className="font-bold">Layers and text</p>
        {book.version === 1 ? <button type="button" className={button} onClick={enableLayers}>Enable layers</button> : <div className="flex flex-wrap items-center gap-2 pt-2">
          <label>Active layer <select aria-label="Active drawing layer" className={button} value={activeLayer?.id} onChange={event => { setLayerId(event.target.value); setSelection(null) }}>{book.layers?.map(layer => <option key={layer.id} value={layer.id}>{layer.name}{layer.visible ? '' : ' (hidden)'}</option>)}</select></label>
          <button type="button" className={button} onClick={() => {
            if (!book.layers || book.layers.length >= 8) { setError('You can add up to eight layers.'); return }
            let n = 1; while (book.layers.some(layer => layer.id === `layer-${n}`)) n++
            const id = `layer-${n}`
            commit({ ...book, layers: [...book.layers, { id, name: `Layer ${n}`, visible: true }] }); setLayerId(id); setSelection(null)
          }}>Add layer</button>
          <button type="button" className={button} onClick={() => { if (activeLayer) { commit({ ...book, layers: book.layers?.map(layer => layer.id === activeLayer.id ? { ...layer, visible: !layer.visible } : layer) }); setSelection(null) } }}>{activeLayer?.visible ? 'Hide layer' : 'Show layer'}</button>
          <button type="button" className={button} onClick={() => {
            if (!activeLayer) return
            const name = prompt('Layer name', activeLayer.name)
            if (name === null) return
            if (!name.trim() || name.length > 50) { setError('Use a layer name between 1 and 50 characters.'); return }
            commit({ ...book, layers: book.layers?.map(layer => layer.id === activeLayer.id ? { ...layer, name: name.trim() } : layer) })
          }}>Rename layer</button>
          <button type="button" className={button} onClick={() => {
            if (!book.layers || !activeLayer) return
            const index = book.layers.findIndex(layer => layer.id === activeLayer.id)
            if (index >= book.layers.length - 1) return
            const layers = [...book.layers]; [layers[index], layers[index + 1]] = [layers[index + 1], layers[index]]; commit({ ...book, layers })
          }}>Move layer forward</button>
          <button type="button" className={button} onClick={() => {
            if (!book.layers || !activeLayer) return
            const index = book.layers.findIndex(layer => layer.id === activeLayer.id)
            if (index <= 0) return
            const layers = [...book.layers]; [layers[index], layers[index - 1]] = [layers[index - 1], layers[index]]; commit({ ...book, layers })
          }}>Move layer backward</button>
          <button type="button" className={button} onClick={() => {
            if (!book.layers || !activeLayer || book.layers.length === 1) { setError('Keep at least one layer.'); return }
            if (!confirm(`Delete ${activeLayer.name} and its contents?`)) return
            const layers = book.layers.filter(layer => layer.id !== activeLayer.id)
            commit({ ...book, layers, strokes: book.strokes.filter(item => item.layerId !== activeLayer.id), images: book.images.filter(item => item.layerId !== activeLayer.id), texts: book.texts?.filter(item => item.layerId !== activeLayer.id) })
            setLayerId(layers[0].id); setSelection(null)
          }}>Delete layer</button>
        </div>}
        <div className="flex flex-wrap gap-2 pt-2"><input aria-label="Drawing text" className="min-h-11 rounded-lg bg-emerald-950 px-3 text-white" maxLength={200} value={textValue} onChange={event => setTextValue(event.target.value)} placeholder="Text to add" /><button type="button" className={button} onClick={addText}>Add text</button></div>
    </div>}
    {!readOnly && <div id="drawing-images" aria-label="Drawing photos" hidden={panel !== 'images'} className="drawing-book-panel absolute right-2 z-10 max-h-[75%] w-[min(22rem,calc(100%-1rem))] space-y-3 overflow-y-auto rounded-xl border p-3 text-sm shadow-xl" style={{ top: 'calc(env(safe-area-inset-top) + 3.75rem)' }}>
      <p className="font-bold">Insert photo</p>
      <label className={`${button} flex cursor-pointer items-center justify-center`}>{imageLoading ? 'Loading photo…' : 'Choose or take a photo'}<input aria-label="Add image from device" type="file" accept="image/*" className="sr-only" disabled={imageLoading} onChange={event => { const file = event.target.files?.[0]; event.target.value = ''; if (file) void uploadImage(file) }} /></label>
      {!!references.length && <div className="space-y-2"><p className="text-xs">From this job</p><div className="flex flex-wrap gap-2">{references.map((ref, index) => <button key={index} type="button" className={button} disabled={imageLoading} onClick={() => { void placeImage(async () => ref.src, ref.label) }}>Add {ref.label}</button>)}</div></div>}
      <p className="text-xs opacity-80">A new photo is selected so you can drag, resize or rotate it straight away. Up to four photos per page.</p>
      {!!book.images.length && <label className="block text-xs">Placed image <select aria-label="Placed image" className={button} value={selected} onChange={event => setSelected(Number(event.target.value))}>{book.images.map((item, index) => <option key={index} value={index}>{item.label} {index + 1}</option>)}</select></label>}
      {image && <div className="grid grid-cols-2 gap-2">{(['x', 'y', 'width', 'height'] as const).map(field => <label key={field} className="text-xs">{field}: {image[field]}<input aria-label={`Image ${field}`} type="range" min={field === 'width' || field === 'height' ? 1 : 0} max={field === 'x' ? 1000 - image.width : field === 'y' ? 1000 - image.height : field === 'width' ? 1000 - image.x : 1000 - image.y} value={image[field]} className="block w-full" onChange={event => {
          const next = Number(event.target.value); const images = book.images.map((item, index) => index === selected ? { ...item, [field]: next } : item); commit({ ...book, images })
        }} /></label>)}<button type="button" className={button} onClick={() => { commit({ ...book, images: book.images.filter((_, index) => index !== selected) }); setSelected(0); setSelection(null) }}>Remove placed image</button></div>}
    </div>}
    <div id="drawing-options" aria-label="Drawing options" hidden={panel !== 'actions'} className="drawing-book-panel absolute left-2 z-10 max-h-[75%] w-[min(32rem,calc(100%-1rem))] space-y-3 overflow-y-auto rounded-xl border p-3 shadow-xl" style={{ top: 'calc(env(safe-area-inset-top) + 3.75rem)' }}>
      <p className="text-xs text-emerald-200">{readOnly ? 'Review the saved drawing and choose a copy to print or save as PDF.' : 'Draw with a finger, stylus or mouse. Written measurements are references; enter and confirm values separately. Save the draft or order to keep this page.'}</p>
      {!readOnly && <div className="flex flex-wrap items-center gap-2">
        <label className="text-xs">Page <select aria-label="Drawing background" className={button} value={book.background} onChange={event => commit({ ...book, background: event.target.value as MeasurementBook['background'] })}><option value="lined">Lined</option><option value="blank">Blank</option><option value="garment">Generic garment background</option></select></label>
        <button type="button" className={button} onClick={addGarmentOutline}>Add {garmentOutline(details?.type || '').label.toLowerCase()} outline</button>
        <button type="button" className={button} disabled={!book.strokes.length} onClick={() => { if (confirm('Clear all strokes? Images will remain.')) { commit({ ...book, strokes: [] }); setSelection(null) } }}>Clear strokes</button>
      </div>}
      {!readOnly && <p className="text-xs text-emerald-200">Hold after drawing a line, rectangle or oval to refine it. {shapeHint}</p>}
      <p className="text-xs text-emerald-200">{readOnly ? 'Use two fingers to move, pinch or twist.' : 'Pencil only turns on automatically when a stylus is detected and ignores palm touches. Turn it off to draw with a finger, use two fingers to move, pinch or twist, or tap with two fingers to undo or three to redo.'}</p>
      <details className="text-xs text-emerald-200">
        <summary className="cursor-pointer">Optional zoom and movement controls</summary>
      <div className="flex flex-wrap items-center gap-2 pt-2" aria-label="Drawing zoom">
        <button type="button" className={button} disabled={zoom <= 100} onClick={() => setZoom(value => Math.max(100, value - 25))}>Zoom out</button>
        <span aria-live="polite" className="min-w-12 text-center text-sm">{zoom}%</span>
        <button type="button" className={button} disabled={zoom >= 300} onClick={() => setZoom(value => Math.min(300, value + 25))}>Zoom in</button>
        <button type="button" className={button} onClick={() => { setZoom(100); setRotation(0); if (viewport.current) { viewport.current.scrollLeft = viewport.current.clientWidth / 2; viewport.current.scrollTop = viewport.current.clientWidth / 2 } }}>Fit page</button>
        {!readOnly && <button type="button" aria-pressed={tool === 'pan'} className={button} onClick={() => setTool(tool === 'pan' ? 'pen' : 'pan')}>{tool === 'pan' ? 'Moving page · tap to draw' : 'Move page'}</button>}
      </div>
      </details>
      <div className="flex flex-wrap gap-2"><label className="text-xs">Copy <select aria-label="Drawing print copy" className={button} style={{ backgroundColor: '#111113', color: '#f2f2f7', colorScheme: 'dark' }} value={copy} onChange={event => setCopy(event.target.value as DrawingCopy)}><option value="tailor">Tailor</option><option value="customer">Customer</option><option value="poshakh">Poshakh</option></select></label>{copy === 'tailor' && <label className="text-xs">Paper <select aria-label="Drawing print format" className={button} style={{ backgroundColor: '#111113', color: '#f2f2f7', colorScheme: 'dark' }} value={format} onChange={event => setFormat(event.target.value as DrawingPrintFormat)}><option value="landscape">A4 landscape</option><option value="portrait">A4 portrait</option><option value="thermal">4 × 6 thermal</option></select></label>}<button type="button" className={button} onClick={() => { setPanel(null); setPreviewOpen(true) }}>Preview full copy</button><button type="button" className={button} onClick={print}>Print / Save PDF</button></div>
    </div>
    {!readOnly && selection && tool === 'select' && <div className="drawing-book-panel absolute left-2 right-2 z-10 flex items-center gap-2 overflow-x-auto rounded-xl border p-2" style={{ bottom: 'calc(env(safe-area-inset-bottom) + 0.5rem)' }} aria-label="Selected drawing item">
      <span className="shrink-0 text-xs">Selected {selection.kind}. Drag it to move.</span>
      <button type="button" className={button} onClick={() => transformSelection(0.9, 0)}>Smaller</button>
      <button type="button" className={button} onClick={() => transformSelection(1.1, 0)}>Larger</button>
      <button type="button" className={button} onClick={() => transformSelection(1, -15)}>Rotate left</button>
      <button type="button" className={button} onClick={() => transformSelection(1, 15)}>Rotate right</button>
      <button type="button" className={`${button} shrink-0`} onClick={() => {
        if (!confirm('Delete the selected item?')) return
        const next = selection.kind === 'stroke' ? { ...book, strokes: book.strokes.filter((_, index) => index !== selection.index) }
          : selection.kind === 'image' ? { ...book, images: book.images.filter((_, index) => index !== selection.index) }
            : { ...book, texts: book.texts?.filter((_, index) => index !== selection.index) }
        commit(next); setSelection(null); setSelected(0)
      }}>Delete selected item</button>
      {selection.kind === 'text' && <><input aria-label="Edit selected text" className="min-h-11 shrink-0 rounded-lg bg-emerald-950 px-3 text-white" maxLength={200} value={textValue} onChange={event => setTextValue(event.target.value)} /><button type="button" className={`${button} shrink-0`} onClick={() => {
        if (!book.texts || !textValue.trim() || /[\r\n]/.test(textValue)) { setError('Enter a single line of text first.'); return }
        const texts = book.texts.map((item, index) => index === selection.index ? { ...item, text: textValue.trim() } : item)
        commit({ ...book, texts })
      }}>Update text</button></>}
    </div>}
    {error && <div role="alert" className="absolute left-2 right-2 z-20 flex items-center justify-between gap-2 rounded-lg bg-red-950 p-3 text-red-200" style={{ top: 'calc(env(safe-area-inset-top) + 3.75rem)' }}><span>{error}</span><button type="button" className={button} onClick={() => setError('')}>Dismiss</button></div>}
    <div ref={stage} className="relative flex min-h-0 flex-1 items-center justify-center" aria-label="Drawing workspace">
      {!readOnly && <div aria-label="Brush size and undo" className="drawing-book-panel absolute left-1 top-1/2 z-[5] flex -translate-y-1/2 flex-col items-center gap-2 rounded-2xl border px-1 py-3 shadow-lg sm:left-2">
        <input aria-label={tool === 'erase' ? 'Drawing eraser size' : 'Drawing pen width'} title={`${tool === 'erase' ? 'Eraser' : 'Pen'} size ${tool === 'erase' ? eraserWidth : width}`} type="range" min={tool === 'erase' ? 4 : 1} max={tool === 'erase' ? 100 : 30} value={tool === 'erase' ? eraserWidth : width} onChange={event => tool === 'erase' ? setEraserWidth(Number(event.target.value)) : setWidth(Number(event.target.value))} className="drawing-book-vertical-range h-24 w-8 sm:h-36 [@media(max-height:500px)]:h-16" />
        <span className="text-[11px] font-bold" aria-live="polite">{tool === 'erase' ? eraserWidth : width}</span>
        <input aria-label="Brush opacity" title={`Brush opacity ${opacity}%`} type="range" min={5} max={100} step={5} value={opacity} disabled={tool === 'erase'} onChange={event => { setOpacity(Number(event.target.value)); if (tool !== 'pen') setTool('pen') }} className="drawing-book-vertical-range h-24 w-8 disabled:opacity-35 sm:h-36 [@media(max-height:500px)]:h-16" />
        <span className="text-[11px] font-bold" aria-live="polite">{opacity}%</span>
        <button type="button" title="Undo" className={iconButton} disabled={!undo.length} onClick={undoDrawing}><Icon name="undo" /><span className="sr-only">Undo</span></button>
        <button type="button" title="Redo" className={iconButton} disabled={!redo.length} onClick={redoDrawing}><Icon name="redo" /><span className="sr-only">Redo</span></button>
      </div>}
      <div aria-label="Page view" className="absolute bottom-2 right-2 z-[5] flex gap-2" style={{ marginBottom: 'env(safe-area-inset-bottom)' }}>
        {!readOnly && <button type="button" aria-pressed={pencilOnly} title="Ignore finger and palm touches on the page; turn off for finger drawing and gestures" className={`${button} drawing-book-panel`} onClick={() => setPencilMode(!pencilOnlyRef.current)}>Pencil only{pencilOnly ? ' · On' : ' · Off'}</button>}
        <button type="button" title="Turn page sideways" className="drawing-book-panel flex h-11 items-center gap-1 rounded-full border px-3 text-xs font-bold shadow-lg" onClick={() => recentre(Math.round(rotation / 90) % 2 ? -90 : 90)}><Icon name="turn" /><span className="sr-only">Turn page</span><span aria-hidden="true" className="hidden [@media(orientation:portrait)_and_(max-width:640px)]:inline">{Math.round(rotation / 90) % 2 ? 'Upright' : 'Fill screen'}</span></button>
        <button type="button" title="Recentre page" className="drawing-book-panel flex h-11 w-11 items-center justify-center rounded-full border shadow-lg" onClick={() => recentre()}><Icon name="recentre" /><span className="sr-only">Recentre</span></button>
      </div>
      <div ref={viewport} className="absolute inset-0 touch-none overflow-hidden" style={{ overscrollBehavior: 'contain' }} onScroll={keepPageInView} onContextMenu={event => event.preventDefault()} aria-label="Drawing page viewport"
        onPointerDown={event => {
          if (event.pointerType === 'pen') {
            if (!readOnly) setPencilMode(true)
          }
          if (event.pointerType === 'touch' && pencilOnlyRef.current && !readOnly) { event.preventDefault(); return }
          if (panel && activePointer.current === null && !touches.current.size) { event.preventDefault(); setPanel(null); return }
          if (event.pointerType === 'touch') {
            if (activePointer.current !== null && activePointerType.current !== 'touch') { event.preventDefault(); return }
            if (!touches.current.size) multiTap.current = { started: event.timeStamp, count: 0, moved: false, starts: new Map() }
            touches.current.set(event.pointerId, { x: event.clientX, y: event.clientY })
            if (multiTap.current) {
              multiTap.current.starts.set(event.pointerId, { x: event.clientX, y: event.clientY })
              multiTap.current.count = Math.max(multiTap.current.count, touches.current.size)
              if (multiTap.current.count > 3) multiTap.current.moved = true
            }
            event.currentTarget.setPointerCapture(event.pointerId)
            event.preventDefault()
            if (touches.current.size >= 2 && !touchGesture.current) {
              const entries = Array.from(touches.current.entries()).slice(0, 2)
              const [first, second] = entries
              const x = (first[1].x + second[1].x) / 2, y = (first[1].y + second[1].y) / 2
              const anchor = page.current ? pagePosition(page.current, x, y) : null
              if (!anchor) { touches.current.delete(event.pointerId); return }
              abandonActive()
              touchGesture.current = true
              pinch.current = { ids: [first[0], second[0]], distance: Math.max(1, Math.hypot(first[1].x - second[1].x, first[1].y - second[1].y)), zoom, rotation, angle: Math.atan2(second[1].y - first[1].y, second[1].x - first[1].x), anchorX: anchor[0], anchorY: anchor[1], x, y }
            }
            if (touchGesture.current) return
          }
          if (readOnly || tool === 'pan') {
            if ((event.pointerType === 'mouse' || event.pointerType === 'touch') && event.button === 0 && viewport.current) {
              panning.current = { pointerId: event.pointerId, x: event.clientX, y: event.clientY, left: viewport.current.scrollLeft, top: viewport.current.scrollTop }
              event.currentTarget.setPointerCapture(event.pointerId)
              event.preventDefault()
            }
            return
          }
          if (activePointer.current !== null || event.button !== 0) return
          event.preventDefault()
          const target = event.target as SVGElement
          if (!onPage(event)) return
          if ((tool === 'pen' || tool === 'erase') && book.version === 2 && !activeLayer?.visible) { setError('Choose a visible layer before drawing or erasing.'); return }
          if (tool === 'erase') {
            const position = point(event)
            if (!position) return
            const latest = { ...book, strokes: book.strokes.flatMap(stroke => book.version === 1 || stroke.layerId === activeLayer?.id ? eraseMeasurementStrokes([stroke], position, position, eraserWidth / 2, A4_RATIO) : [stroke]) }
            if (!validateMeasurementBook(latest)) { setError('Eraser would make this page too complex. Undo or simplify the drawing.'); return }
            erasing.current = { original: book, latest, last: position }
            activePointer.current = event.pointerId
            activePointerType.current = event.pointerType
            latestBook.current = latest; setBook(latest); setError('')
            event.currentTarget.setPointerCapture(event.pointerId)
            return
          }
          if (tool === 'move' || tool === 'select') {
            const imageIndex = target.getAttribute('data-image'), strokeIndex = target.getAttribute('data-stroke'), textIndex = target.getAttribute('data-text')
            const item: BookSelection | null = imageIndex !== null ? { kind: 'image', index: Number(imageIndex) }
              : tool === 'select' && strokeIndex !== null ? { kind: 'stroke', index: Number(strokeIndex) }
              : tool === 'select' && textIndex !== null ? { kind: 'text', index: Number(textIndex) } : null
            if (!item) { if (tool === 'select') setSelection(null); return }
            const start = point(event)
            if (!start) return
            if (item.kind === 'image') setSelected(item.index)
            if (tool === 'select') {
              setSelection(item)
              const layer = item.kind === 'image' ? book.images[item.index]?.layerId : item.kind === 'stroke' ? book.strokes[item.index]?.layerId : book.texts?.[item.index]?.layerId
              if (layer) setLayerId(layer)
              if (item.kind === 'text') setTextValue(book.texts?.[item.index]?.text || '')
            }
            dragging.current = { selection: item, start, original: book, latest: book }
          } else { const start = point(event); if (!start) return; current.current = { color, width, points: [start], ...(opacity < 100 ? { opacity: opacity / 100 } : {}), ...(activeLayer ? { layerId: activeLayer.id } : {}) }; setActive({ ...current.current, points: [start] }) }
          activePointer.current = event.pointerId
          activePointerType.current = event.pointerType
          event.currentTarget.setPointerCapture(event.pointerId)
        }}
        onPointerMove={event => {
          if (event.pointerType === 'touch' && pencilOnlyRef.current && !readOnly) { event.preventDefault(); return }
          if (!event.currentTarget.hasPointerCapture(event.pointerId)) return
          if (event.pointerType === 'touch' && touches.current.has(event.pointerId)) {
            touches.current.set(event.pointerId, { x: event.clientX, y: event.clientY })
            const start = multiTap.current?.starts.get(event.pointerId)
            if (start && Math.hypot(event.clientX - start.x, event.clientY - start.y) > 10 && multiTap.current) multiTap.current.moved = true
            const gesture = pinch.current
            if (gesture) {
              const first = touches.current.get(gesture.ids[0]), second = touches.current.get(gesture.ids[1])
              if (first && second) {
                gesture.x = (first.x + second.x) / 2; gesture.y = (first.y + second.y) / 2
                const nextZoom = Math.max(100, Math.min(300, Math.round(gesture.zoom * Math.hypot(first.x - second.x, first.y - second.y) / gesture.distance)))
                const twisted = Math.round((gesture.rotation + (Math.atan2(second.y - first.y, second.x - first.x) - gesture.angle) * 180 / Math.PI) * 10) / 10
                const nextRotation = Math.abs(twisted - Math.round(twisted / 90) * 90) < 6 ? Math.round(twisted / 90) * 90 : twisted
                const position = { anchorX: gesture.anchorX, anchorY: gesture.anchorY, x: gesture.x, y: gesture.y }
                pendingPinch.current = nextZoom === zoom && nextRotation === rotation ? null : position
                positionPinch(position)
                setZoom(nextZoom)
                setRotation(nextRotation)
              }
              return
            }
            if (touchGesture.current) return
          }
          if (panning.current?.pointerId === event.pointerId && viewport.current) {
            viewport.current.scrollLeft = panning.current.left - (event.clientX - panning.current.x)
            viewport.current.scrollTop = panning.current.top - (event.clientY - panning.current.y)
          } else if (activePointer.current !== event.pointerId) return
          else if (erasing.current) {
            const now = point(event), erase = erasing.current
            if (!now) return
            const latest = { ...erase.latest, strokes: erase.latest.strokes.flatMap(stroke => book.version === 1 || stroke.layerId === activeLayer?.id ? eraseMeasurementStrokes([stroke], erase.last, now, eraserWidth / 2, A4_RATIO) : [stroke]) }
            if (!validateMeasurementBook(latest)) { setError('Eraser would make this page too complex. Undo or simplify the drawing.'); return }
            erase.last = now; erase.latest = latest; latestBook.current = latest; setBook(latest)
          } else if (dragging.current) {
            const drag = dragging.current; const now = point(event)
            if (!now) return
            const dx = now[0] - drag.start[0], dy = now[1] - drag.start[1], selected = drag.selection
            if (selected.kind === 'image') {
              const original = drag.original.images[selected.index]
              const x = Math.max(0, Math.min(1000 - original.width, original.x + dx))
              const y = Math.max(0, Math.min(1000 - original.height, original.y + dy))
              drag.latest = { ...drag.original, images: drag.original.images.map((item, index) => index === selected.index ? { ...item, x, y } : item) }
            } else if (selected.kind === 'stroke') {
              const original = drag.original.strokes[selected.index]
              const xs = original.points.map(p => p[0]), ys = original.points.map(p => p[1])
              const mx = Math.max(-Math.min(...xs), Math.min(1000 - Math.max(...xs), dx)), my = Math.max(-Math.min(...ys), Math.min(1000 - Math.max(...ys), dy))
              drag.latest = { ...drag.original, strokes: drag.original.strokes.map((item, index) => index === selected.index ? { ...item, points: item.points.map(([x, y]) => [x + mx, y + my] as BookPoint) } : item) }
            } else {
              drag.latest = { ...drag.original, texts: drag.original.texts?.map((item, index) => index === selected.index ? { ...item, x: Math.max(0, Math.min(1000, item.x + dx)), y: Math.max(0, Math.min(1000, item.y + dy)) } : item) }
            }
            latestBook.current = drag.latest; setBook(drag.latest)
          } else if (current.current && current.current.points.length < 20000) {
            if (unsnapped.current) { current.current = unsnapped.current; unsnapped.current = null; setShapeHint('') }
            const points = current.current.points
            const samples = event.nativeEvent?.getCoalescedEvents?.() || []
            for (const sample of [...samples, event]) {
              if (points.length >= 20000) break
              const next = point(sample), last = points[points.length - 1]
              if (!next) return
              if (last[0] !== next[0] || last[1] !== next[1]) points.push(next)
            }
            if (strokeFrame.current === null) strokeFrame.current = window.requestAnimationFrame(() => {
              strokeFrame.current = null
              if (current.current) setActive({ ...current.current, points: [...current.current.points] })
            })
            scheduleShape()
          }
        }}
        onPointerUp={finishPointer} onPointerCancel={finishPointer} onLostPointerCapture={finishPointer}>
      <div style={stageSize ? { boxSizing: 'content-box', width: `${pageBox.current.width}px`, padding: `${stageSize.height / 2}px ${stageSize.width / 2}px` } : { boxSizing: 'content-box', width: `${zoom * boxWidth}%`, padding: '50%' }}>
      <div style={{ position: 'relative', width: '100%', aspectRatio: `${boxWidth} / ${boxHeight}` }}>
      <svg ref={page} xmlns="http://www.w3.org/2000/svg" viewBox={`0 0 ${1000 * A4_RATIO} 1000`} role="img" aria-label="Drawing canvas" style={{ position: 'absolute', left: '50%', top: '50%', width: `${100 / boxWidth}%`, maxWidth: 'none', aspectRatio: '297 / 210', transform: `translate(-50%, -50%) rotate(${rotation}deg)` }} className="block rounded-lg bg-white shadow-2xl">
        <rect width={1000 * A4_RATIO} height="1000" fill="#ffffff" />
        {book.background === 'lined' && Array.from({ length: 19 }, (_, i) => <line key={i} x1="0" x2={1000 * A4_RATIO} y1={(i + 1) * 50} y2={(i + 1) * 50} stroke="#cbd5e1" />)}
        {book.background === 'garment' && <path transform={`translate(${(A4_RATIO - 1) * 500} 0)`} d="M300 180 L420 130 Q500 230 580 130 L700 180 L810 330 L710 400 L650 320 L700 850 L300 850 L350 320 L290 400 L190 330 Z" fill="none" stroke="#94a3b8" strokeWidth="5" />}
        {displayLayers.map(layer => <g key={layer.id || 'legacy'}>
          {book.images.map((item, index) => item.layerId !== layer.id ? null : <image key={index} data-image={index} href={item.src} x={item.x * A4_RATIO} y={item.y} width={item.width * A4_RATIO} height={item.height} transform={item.rotation ? `rotate(${item.rotation} ${(item.x + item.width / 2) * A4_RATIO} ${item.y + item.height / 2})` : undefined} preserveAspectRatio="xMidYMid meet" onError={() => setError(`Could not load ${item.label}. Check the image before printing.`)} />)}
          <g style={{ pointerEvents: tool === 'move' ? 'none' : undefined }}>
            {[...book.strokes, ...(active ? [active] : [])].map((stroke, index) => stroke.layerId !== layer.id ? null : <g key={index}>
              {stroke.points.length === 1
                ? <circle data-stroke={index} cx={stroke.points[0][0] * A4_RATIO} cy={stroke.points[0][1]} r={stroke.width / 2} fill={stroke.color} opacity={stroke.opacity} />
                : <polyline data-stroke={index} points={stroke.points.map(([x, y]) => `${x * A4_RATIO},${y}`).join(' ')} fill="none" stroke={stroke.color} strokeWidth={stroke.width} strokeOpacity={stroke.opacity} strokeLinecap="round" strokeLinejoin="round" />}
              {!readOnly && tool === 'select' && (stroke.points.length === 1
                ? <circle data-stroke={index} data-editor-selection="true" cx={stroke.points[0][0] * A4_RATIO} cy={stroke.points[0][1]} r={Math.max(stroke.width / 2, 15)} fill="transparent" />
                : <polyline data-stroke={index} data-editor-selection="true" points={stroke.points.map(([x, y]) => `${x * A4_RATIO},${y}`).join(' ')} fill="none" stroke="transparent" strokeWidth={Math.max(stroke.width, 30)} strokeLinecap="round" strokeLinejoin="round" />)}
            </g>)}
          </g>
          {book.texts?.map((item, index) => item.layerId !== layer.id ? null : <text key={index} data-text={index} x={item.x * A4_RATIO} y={item.y} fontSize={item.size} fill={item.color} transform={item.rotation ? `rotate(${item.rotation} ${item.x * A4_RATIO} ${item.y})` : undefined}>{item.text}</text>)}
        </g>)}
        {!readOnly && tool === 'select' && selection && <g data-editor-selection="true" pointerEvents="none" fill="none" stroke="#2563eb" strokeWidth="3" strokeDasharray="8 5">
          {selectedStroke && <polyline points={selectedStroke.points.map(([x, y]) => `${x * A4_RATIO},${y}`).join(' ')} />}
          {selectedImage && <rect x={selectedImage.x * A4_RATIO} y={selectedImage.y} width={selectedImage.width * A4_RATIO} height={selectedImage.height} transform={selectedImage.rotation ? `rotate(${selectedImage.rotation} ${(selectedImage.x + selectedImage.width / 2) * A4_RATIO} ${selectedImage.y + selectedImage.height / 2})` : undefined} />}
          {selectedText && <rect x={selectedText.x * A4_RATIO} y={selectedText.y - selectedText.size} width={Math.min(1000 * A4_RATIO - selectedText.x * A4_RATIO, selectedText.text.length * selectedText.size * 0.6)} height={selectedText.size * 1.2} transform={selectedText.rotation ? `rotate(${selectedText.rotation} ${selectedText.x * A4_RATIO} ${selectedText.y})` : undefined} />}
        </g>}
      </svg>
      </div>
      </div>
      </div>
    </div>
    {previewOpen && <div role="region" aria-label="Drawing copy preview" className="absolute inset-0 z-30 flex flex-col bg-[#0b1f17]" style={{ paddingTop: 'env(safe-area-inset-top)' }}>
      <div className="flex flex-wrap items-center gap-2 border-b border-emerald-800 p-2">
        <label className="text-xs">Copy <select aria-label="Preview print copy" className={button} style={{ backgroundColor: '#111113', color: '#f2f2f7', colorScheme: 'dark' }} value={copy} onChange={event => setCopy(event.target.value as DrawingCopy)}><option value="tailor">Tailor</option><option value="customer">Customer</option><option value="poshakh">Poshakh</option></select></label>
        {copy === 'tailor' && <label className="text-xs">Paper <select aria-label="Preview print format" className={button} style={{ backgroundColor: '#111113', color: '#f2f2f7', colorScheme: 'dark' }} value={format} onChange={event => setFormat(event.target.value as DrawingPrintFormat)}><option value="landscape">A4 landscape</option><option value="portrait">A4 portrait</option><option value="thermal">4 × 6 thermal</option></select></label>}
        <button type="button" className={button} onClick={print}>Print / Save PDF</button>
        <button type="button" className={button} onClick={() => setPreviewOpen(false)}>View drawing</button>
        <button type="button" className={button} onClick={close}>Close</button>
        {(previewError || error) && <p role="alert" className="w-full text-sm text-red-200">{previewError || error}</p>}
      </div>
      <iframe ref={previewFrame} title="Drawing copy preview" className="min-h-0 w-full flex-1 border-0 bg-[#e6eae4]" />
    </div>}
  </div>
}
