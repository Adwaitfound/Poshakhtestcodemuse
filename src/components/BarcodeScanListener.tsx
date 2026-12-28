'use client'
import { useEffect, useRef, useCallback, useState } from 'react'

/**
 * BarcodeScanListener
 * Physical barcode scanners behave like a keyboard — they type characters
 * very fast (< 50ms between keystrokes) and finish with Enter.
 * Listens for that pattern globally and fires onScan with the scanned value.
 */
export default function BarcodeScanListener({
  onScan,
  enabled = true,
  minLength = 4,
  maxDelay = 100,
  ignoreInputs = false,
}: {
  onScan?: (value: string) => void
  enabled?: boolean
  minLength?: number
  maxDelay?: number
  ignoreInputs?: boolean
}) {
  const bufferRef = useRef('')
  const lastKeyTimeRef = useRef(0)
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const [lastScan, setLastScan] = useState<string | null>(null)
  const [showToast, setShowToast] = useState(false)

  const resetBuffer = useCallback(() => {
    bufferRef.current = ''
  }, [])

  useEffect(() => {
    if (!enabled) return

    const handleKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement)?.tagName?.toLowerCase()
      if (ignoreInputs && (tag === 'input' || tag === 'textarea' || tag === 'select' || (e.target as HTMLElement)?.isContentEditable)) {
        resetBuffer()
        return
      }
      if (tag === 'input' || tag === 'textarea' || tag === 'select') {
        const now = Date.now()
        const timeSinceLast = now - lastKeyTimeRef.current
        if (timeSinceLast > maxDelay && bufferRef.current.length < 3) {
          resetBuffer()
          return
        }
      }

      const now = Date.now()
      const timeSinceLast = now - lastKeyTimeRef.current
      lastKeyTimeRef.current = now

      if (timeSinceLast > maxDelay && bufferRef.current.length > 0) {
        resetBuffer()
      }

      if (e.key === 'Enter') {
        if (bufferRef.current.length >= minLength) {
          const value = bufferRef.current.trim()
          e.preventDefault()
          e.stopPropagation()
          setLastScan(value)
          setShowToast(true)
          onScan?.(value)
          if (timerRef.current) clearTimeout(timerRef.current)
          timerRef.current = setTimeout(() => setShowToast(false), 3000)
        }
        resetBuffer()
        return
      }

      if (e.key.length === 1) {
        bufferRef.current += e.key
      }
    }

    window.addEventListener('keydown', handleKeyDown, true)
    return () => {
      window.removeEventListener('keydown', handleKeyDown, true)
      if (timerRef.current) clearTimeout(timerRef.current)
    }
  }, [enabled, onScan, minLength, maxDelay, ignoreInputs, resetBuffer])

  if (!showToast || !lastScan) return null

  return (
    <div className="fixed top-4 left-1/2 -translate-x-1/2 z-[200] animate-pulse">
      <div className="bg-emerald-800 border-2 border-lime-400 text-white px-4 py-2 rounded-xl shadow-2xl flex items-center gap-2">
        <span className="text-lg">📡</span>
        <div>
          <p className="text-xs text-lime-300 font-bold">Barcode Scanned</p>
          <p className="text-sm font-mono">{lastScan}</p>
        </div>
      </div>
    </div>
  )
}
