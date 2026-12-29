'use client'

import { useEffect, useId, useRef, useState, type ReactNode } from 'react'
import { Camera, ScanLine } from 'lucide-react'
import { scannerCameraError } from '@/lib/scanner-camera'

export type ScanHandler = (value: string) => void | boolean | Promise<void | boolean>

export default function ScanCapture({ onScanned, onDecoded, camera = true, disabled=false, middle }: {
  onScanned: ScanHandler
  onDecoded?: (value: string) => void
  camera?: boolean
  disabled?:boolean
  // Rendered between the scanbox and the manual input, matching the
  // approved prototype order: scanbox → mode segmented → input → look up.
  middle?: ReactNode
}) {
  const containerId = `scan-${useId().replace(/:/g, '')}`
  const handlerRef = useRef(onScanned)
  const decodedRef = useRef(onDecoded)
  const busyRef = useRef(false)
  const disabledRef = useRef(disabled)
  disabledRef.current=disabled
  const lastRef = useRef({ value: '', time: 0 })
  const mountedRef = useRef(true)
  const cleanupRef = useRef<Promise<void>>(Promise.resolve())
  const photoInputRef = useRef<HTMLInputElement>(null)
  const photoBusyRef = useRef(false)
  const [photoBusy, setPhotoBusy] = useState(false)
  const [busy, setBusy] = useState(false)
  const [input, setInput] = useState('')
  const [cameraEnabled, setCameraEnabled] = useState(false)
  const [cameraState, setCameraState] = useState<'idle' | 'starting' | 'running' | 'failed'>('idle')
  const [cameraError, setCameraError] = useState('')
  const [error, setError] = useState('')
  const [lastRead, setLastRead] = useState('')
  handlerRef.current = onScanned
  decodedRef.current = onDecoded

  const submit = async (raw: string) => {
    const value = raw.trim()
    const now = Date.now()
    if (!value || disabledRef.current || busyRef.current || (lastRef.current.value === value && now - lastRef.current.time < 1500)) return
    busyRef.current = true
    lastRef.current = { value, time: now }
    setBusy(true)
    setError('')
    setLastRead(value)
    try {
      decodedRef.current?.(value)
      await handlerRef.current(value)
    } catch (scanError) {
      if (mountedRef.current) setError((scanError as Error).message || 'Could not validate barcode. Try again.')
    } finally {
      busyRef.current = false
      if (mountedRef.current) setBusy(false)
    }
  }
  const submitRef = useRef(submit)
  submitRef.current = submit

  useEffect(() => {
    mountedRef.current = true
    return () => { mountedRef.current = false }
  }, [])

  useEffect(() => {
    if (!cameraEnabled) return
    let active = true
    let scanner: import('html5-qrcode').Html5Qrcode | null = null
    const start = async () => {
      try {
        await cleanupRef.current.catch(() => {})
        if (!active) return
        if (!window.isSecureContext) throw new Error('Camera scanning requires HTTPS or localhost. Use a scanner or enter the code below.')
        if (!navigator.mediaDevices?.getUserMedia) throw new Error('Camera capture is not supported in this browser. Open the secure app directly in Chrome.')
        const { Html5Qrcode, Html5QrcodeSupportedFormats } = await import('html5-qrcode')
        if (!active) return
        scanner = new Html5Qrcode(containerId, {
          formatsToSupport: [Html5QrcodeSupportedFormats.CODE_128, Html5QrcodeSupportedFormats.CODE_39, Html5QrcodeSupportedFormats.EAN_13, Html5QrcodeSupportedFormats.EAN_8, Html5QrcodeSupportedFormats.UPC_A, Html5QrcodeSupportedFormats.UPC_E, Html5QrcodeSupportedFormats.QR_CODE, Html5QrcodeSupportedFormats.DATA_MATRIX],
          verbose: false,
          // Native BarcodeDetector on Android Chrome decodes 1D labels far
          // more reliably than the JS fallback; ignored where unsupported.
          experimentalFeatures: { useBarCodeDetectorIfSupported: true },
        })
        // No fixed aspectRatio: forcing 16:9 landscape on a portrait phone
        // crops/letterboxes the feed and 1D barcodes never decode. Wide,
        // short scan box suits CODE_128 labels; fps 10 reduces motion blur.
        const scanConfig = {
          fps: 10,
          // Match the approved lime frame (left/right 12%, top/bottom 22%
          // of the 230px scanbox) so what staff see is what decodes.
          qrbox: (width: number, height: number) => ({ width: Math.floor(width * 0.76), height: Math.floor(height * 0.56) }),
          disableFlip: false,
        }
        const onDecode = (value: string) => { if (active) void submitRef.current(value) }
        // Single start only, simple constraint (the pre-existing working
        // form). Never call start() twice on one Html5Qrcode instance:
        // a rejected first start leaves it mid-transition and the retry
        // throws "Cannot transition to a new state, already under
        // transition" on iPhone Safari.
        await scanner.start({ facingMode: 'environment' }, scanConfig, onDecode, () => {})
        if (active) setCameraState('running')
      } catch (cameraError) {
        let permissionGranted = false
        if (navigator.permissions?.query) {
          try { permissionGranted = (await navigator.permissions.query({ name: 'camera' as PermissionName })).state === 'granted' }
          catch (failure) { console.warn('Camera permission status is unavailable in this browser', failure) }
        }
        if (active) {
          setCameraError(scannerCameraError(cameraError, permissionGranted))
          setCameraState('failed')
          setCameraEnabled(false)
        }
      }
    }
    const started = start()
    return () => {
      active = false
      cleanupRef.current = started.then(async () => {
        // Never throw: a failed/transitioning scanner must not poison
        // the next start (html5-qrcode throws transition errors here).
        try { if (scanner?.isScanning) await scanner.stop() } catch { /* already stopped/transitioning */ }
        try { scanner?.clear() } catch { /* ignore */ }
      })
      // Keep cleanup failures visible without an unhandled rejection; the next start
      // still waits on the original promise and will not open a second camera session.
      void cleanupRef.current.catch(() => {})
    }
  }, [cameraEnabled, containerId])

  const scanPhoto = async (file: File) => {
    if (photoBusyRef.current || disabledRef.current) return
    photoBusyRef.current = true
    setPhotoBusy(true)
    setError('')
    let scanner: import('html5-qrcode').Html5Qrcode | null = null
    try {
      await cleanupRef.current.catch(() => {})
      if (!mountedRef.current) return
      const { Html5Qrcode } = await import('html5-qrcode')
      if (!mountedRef.current) return
      scanner = new Html5Qrcode(`${containerId}-photo`, { verbose: false })
      const value = await scanner.scanFile(file, false)
      if (mountedRef.current) await submitRef.current(value)
    } catch (failure) {
      if (mountedRef.current) setError(`Could not read the barcode photo. Take a sharp, well-lit photo of the full barcode, or type the code. ${failure instanceof Error ? failure.message : String(failure)}`)
    } finally {
      try { scanner?.clear() }
      catch (failure) { console.error('Could not clear barcode photo scanner', failure) }
      photoBusyRef.current = false
      if (mountedRef.current) setPhotoBusy(false)
    }
  }

  return (
    <div className="px-scancapture w-full space-y-3">
      {camera && <div className="px-scanbox">
        <div id={containerId} hidden={!cameraEnabled} className="px-scan-viewport" />
        {!cameraEnabled && <span className="px-scan-placeholder">Point camera at barcode</span>}
        <div className="px-scanline" aria-hidden="true" />
      </div>}
      {camera && <button type="button" disabled={photoBusy || disabled || cameraState === 'starting'} aria-pressed={cameraEnabled} onClick={() => {
        setCameraError('')
        setCameraState(cameraEnabled ? 'idle' : 'starting')
        setCameraEnabled(previous => !previous)
      }} className="px-scan-cta"><Camera className="h-4 w-4" />{cameraEnabled ? 'Stop camera' : cameraState === 'failed' ? 'Retry camera' : 'Start camera'}</button>}
      {cameraState === 'starting' && <p role="status" className="px-scan-status">Allow camera access when prompted. Waiting for camera...</p>}
      {cameraState === 'running' && cameraEnabled && <p role="status" className="px-scan-status">Camera on — hold the barcode inside the box, flat and well lit.</p>}
      {cameraError && <p role="alert" className="px-scan-error">{cameraError}</p>}
      {middle}
      <input ref={photoInputRef} aria-label="Barcode camera photo" type="file" accept="image/*" capture="environment" className="hidden" onChange={event => {
        const file = event.currentTarget.files?.[0]
        event.currentTarget.value = ''
        if (file) void scanPhoto(file)
      }} />
      <div id={`${containerId}-photo`} hidden />
      <form className="space-y-3" onSubmit={event => { event.preventDefault(); if (!busyRef.current) { void submit(input); setInput('') } }}>
        <input aria-label="Barcode or scanner input" disabled={disabled} autoFocus={!camera} value={input} onChange={event => setInput(event.target.value)} placeholder="Or type barcode / SKU" className="px-scan-input" />
        <button type="submit" disabled={busy || disabled || !input.trim()} className="px-scan-cta px-scan-cta-lime"><ScanLine className="h-5 w-5" />Look up barcode</button>
      </form>
      {camera && !cameraEnabled && <div className="px-scan-card">
        <button type="button" disabled={photoBusy || busy || disabled} onClick={() => photoInputRef.current?.click()} className="px-scan-cardrow"><span><b>{photoBusy ? 'Reading barcode photo...' : 'Scan with phone camera photo'}</b><small>Fallback if live camera fails · decoded on this device, not uploaded</small></span><span aria-hidden="true">→</span></button>
      </div>}
      {error && <p role="alert" className="px-scan-error">{error}</p>}
      {lastRead && <p role="status" className="px-scan-status break-all">{busy ? 'Validating' : 'Read'}: {lastRead}</p>}
    </div>
  )
}