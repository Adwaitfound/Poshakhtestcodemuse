'use client'

import { useState } from 'react'
import { ImageOff } from 'lucide-react'

export default function MaterialPhoto({ src, name, enlarge = false }: { src?: string; name: string; enlarge?: boolean }) {
  const [failedSrc, setFailedSrc] = useState<string>()
  if (!src || failedSrc === src) return <span className="flex h-full min-h-20 w-full flex-col items-center justify-center gap-2 rounded-2xl bg-emerald-900/60 p-2 text-center text-xs text-emerald-100"><ImageOff className="h-5 w-5" aria-hidden="true" />Photo unavailable</span>
  const image = <img src={src} alt={name} loading="lazy" onError={() => setFailedSrc(src)} className="h-full w-full rounded-2xl object-cover" />
  return enlarge ? <a href={src} target="_blank" rel="noreferrer" aria-label={`Enlarge ${name} photo`} className="block h-full w-full rounded-2xl focus-visible:outline focus-visible:outline-2 focus-visible:outline-violet-300">{image}</a> : image
}
