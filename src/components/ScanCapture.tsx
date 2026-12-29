'use client'

import { useEffect, useId, useRef, useState } from 'react'
import { Camera, ScanLine } from 'lucide-react'
import { scannerCameraError } from '@/lib/scanner-camera'

export type ScanHandler = (value: string) => void | boolean | Promise<void | boolean>

export default function ScanCapture({ onScanned, onDecoded, camera = true, disabled=false }: {
  onScanned: ScanHandler
  onDecoded?: (value: string) => void
  camera?: boolean
  disabled?:boolean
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
        await cleanupRef.current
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
          qrbox: (width: number, height: number) => ({ width: Math.floor(Math.min(width * 0.94, 680)), height: Math.floor(Math.min(height * 0.45, 240)) }),
          disableFlip: false,
        }
        const onDecode = (value: string) => { if (active) void submitRef.current(value) }
        try {
          await scanner.start(
            { facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1080 } },
            scanConfig, onDecode, () => {},
          )
        } catch (firstError) {
          // Rear-camera constraint rejected (some iOS/desktop browsers):
          // retry once with the default camera before giving up.
          if (!active) throw firstError
          try { if (scanner.isScanning) await scanner.stop() } catch { /* not started */ }
          await scanner.start({ facingMode: 'environment' }, scanConfig, onDecode, () => {})
        }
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
        try {
          if (scanner?.isScanning) await scanner.stop()
          scanner?.clear()
        } catch (failure) {
          console.error('Could not release barcode scanner camera', failure)
          if (mountedRef.current) {
            setCameraError('The previous camera session could not close. Reload this page before trying the camera again.')
            setCameraState('failed')
          }
          throw failure
        }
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
      await cleanupRef.current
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
    <div className="w-full space-y-3">
      <button type="button" disabled={photoBusy || disabled} aria-pressed={cameraEnabled} onClick={() => {
        setCameraError('')
        setCameraState(cameraEnabled ? 'idle' : 'starting')
        setCameraEnabled(previous => !previous)
      }} className="flex min-h-11 items-center gap-2 rounded-lg border border-emerald-700 px-3 text-sm text-emerald-200"><Camera className="h-4 w-4" />{cameraEnabled ? 'Stop camera' : cameraState === 'failed' ? 'Retry camera' : 'Start camera'}</button>
      {cameraState === 'starting' && <p role="status" className="text-sm text-emerald-200">Allow camera access when prompted. Waiting for camera...</p>}
      {cameraState === 'running' && cameraEnabled && <p role="status" className="text-sm text-emerald-200">Camera on — hold the barcode inside the box, flat and well lit.</p>}
      <div id={containerId} hidden={!cameraEnabled} className="min-h-[230px] w-full overflow-hidden rounded-lg bg-black [&_video]:!w-full" />
      {cameraError && <p role="alert" className="text-sm text-red-300">{cameraError}</p>}
      {!cameraEnabled && <div className="space-y-1">
        <button type="button" disabled={photoBusy || busy || disabled} onClick={() => photoInputRef.current?.click()} className="min-h-11 rounded-lg border border-emerald-700 px-3 text-sm text-emerald-200">{photoBusy ? 'Reading barcode photo...' : 'Scan with phone camera photo'}</button>
        <p className="text-xs text-emerald-300">If Chrome blocks live scanning, use the phone camera instead. Barcode photos are decoded on this device, not uploaded.</p>
      </div>}
      <input ref={photoInputRef} aria-label="Barcode camera photo" type="file" accept="image/*" capture="environment" className="hidden" onChange={event => {
        const file = event.currentTarget.files?.[0]
        event.currentTarget.value = ''
        if (file) void scanPhoto(file)
      }} />
      <div id={`${containerId}-photo`} hidden />
      <form className="flex gap-2" onSubmit={event => { event.preventDefault(); if (!busyRef.current) { void submit(input); setInput('') } }}>
        <input aria-label="Barcode or scanner input" disabled={disabled} autoFocus={!camera} value={input} onChange={event => setInput(event.target.value)} placeholder="Scan, type or paste code" className="min-h-12 min-w-0 flex-1 rounded-lg border border-emerald-700 bg-gray-950 px-3 text-base text-white" />
        <button type="submit" disabled={busy || disabled || !input.trim()} title="Read barcode" aria-label="Read barcode" className="flex h-12 w-12 shrink-0 items-center justify-center rounded-lg bg-lime-400 text-emerald-950 disabled:opacity-50"><ScanLine className="h-5 w-5" /></button>
      </form>
      {error && <p role="alert" className="text-sm text-red-300">{error}</p>}
      {lastRead && <p role="status" className="break-all text-xs text-emerald-200">{busy ? 'Validating' : 'Read'}: {lastRead}</p>}
    </div>
  )
}