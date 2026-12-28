'use client'

import { useState } from 'react'
import { ImageOff } from 'lucide-react'

// Shows the product image, or a placeholder when there is no image or it fails to load (for example a 403 from the image route).
export default function ScanThumb({ src, alt, className = 'h-14 w-14', fit = 'cover' }: { src?: string | null; alt: string; className?: string; fit?: 'cover' | 'contain' }) {
  const [failed, setFailed] = useState(false)
  if (!src || failed) {
    return (
      <div role="img" aria-label={alt || 'No image'} title={src ? 'Image could not load' : 'No image'} className={`${className} flex shrink-0 items-center justify-center rounded-lg border border-emerald-800 bg-emerald-950 text-emerald-400`}>
        <ImageOff className="h-5 w-5" />
      </div>
    )
  }
  return <img src={src} alt={alt} onError={() => setFailed(true)} className={`${className} shrink-0 rounded-lg ${fit === 'contain' ? 'bg-black object-contain' : 'object-cover'}`} />
}
