'use client'

import { useState } from 'react'
import { Shirt } from 'lucide-react'

export default function TailorProductImage({ image, fallback, name, className = 'h-16 w-14' }: {
  image?: string | null
  fallback?: string | null
  name: string
  className?: string
}) {
  const [failed, setFailed] = useState<string[]>([])
  const [expanded, setExpanded] = useState(false)
  const url = [image, fallback].find(value => value && !failed.includes(value))
  if (!url) return <span title={`Image unavailable for ${name}`} aria-label={`Image unavailable for ${name}`} className={`${className} flex shrink-0 items-center justify-center rounded-lg border border-gray-800 bg-black text-gray-500`}><Shirt size={24} /></span>
  return <>
    <button type="button" aria-label={`View image of ${name}`} onClick={() => setExpanded(true)} className={`${className} shrink-0 overflow-hidden rounded-lg border border-gray-800 bg-black`}>
      <img src={url} alt={name} loading="lazy" className="h-full w-full object-cover" onError={() => setFailed(current => [...current, url])} />
    </button>
    {expanded && <div role="dialog" aria-modal="true" aria-label={`Image of ${name}`} className="fixed inset-0 z-[120] flex flex-col items-center justify-center gap-4 bg-black/95 p-5" onClick={() => setExpanded(false)} onKeyDown={event => { if (event.key === 'Escape') setExpanded(false) }}>
      <button type="button" autoFocus onClick={() => setExpanded(false)} className="rounded-lg border border-gray-600 px-4 py-2 text-white">Close image</button>
      <img src={url} alt={name} className="max-h-[75vh] max-w-full object-contain" onClick={event => event.stopPropagation()} />
    </div>}
  </>
}
