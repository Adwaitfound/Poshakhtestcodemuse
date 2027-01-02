'use client'

import { useEffect, useRef, useState } from 'react'

const PHOTO_HREF = /^(data:image\/|blob:)|\/api\/fc\/order-media\/|\/sb-storage\/|\/storage\/v1\/object\/|\.(jpe?g|png|webp|gif|heic|avif)(\?|#|$)/i

// Photo links used to open a new tab, which traps the installed iPad app with no way back.
// Any link around an image now opens in this in-app viewer instead, with a clear Close button.
export default function PhotoViewerHost() {
  const dialog = useRef<HTMLDialogElement>(null)
  const [photo, setPhoto] = useState<{ src: string; alt: string } | null>(null)
  const [failed, setFailed] = useState(false)

  useEffect(() => {
    function onClick(event: MouseEvent) {
      if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey) return
      const link = (event.target as Element | null)?.closest?.('a[href]') as HTMLAnchorElement | null
      if (!link || link.hasAttribute('download') || link.dataset.noViewer !== undefined) return
      const href = link.getAttribute('href') || ''
      const image = link.querySelector('img')
      if (!image || !PHOTO_HREF.test(href)) return
      event.preventDefault()
      setFailed(false)
      setPhoto({ src: link.href || href, alt: image.alt || 'Photo' })
    }
    document.addEventListener('click', onClick, true)
    return () => document.removeEventListener('click', onClick, true)
  }, [])

  useEffect(() => {
    const element = dialog.current
    if (!element) return
    if (photo && !element.open) element.showModal()
    if (!photo && element.open) element.close()
  }, [photo])

  return (
    <dialog ref={dialog} aria-label={photo?.alt || 'Photo'} onClose={() => setPhoto(null)} onCancel={() => setPhoto(null)}
      onClick={event => { if (event.target === event.currentTarget) setPhoto(null) }}
      className="m-0 h-[100dvh] max-h-none w-screen max-w-none overflow-auto bg-black/95 p-0 backdrop:bg-black/90">
      {photo && <div className="flex min-h-full items-center justify-center p-2 pt-16" onClick={event => { if (event.target === event.currentTarget) setPhoto(null) }}>
        {failed
          ? <p className="rounded-2xl bg-white/10 px-6 py-8 text-center text-base font-bold text-white">Photo unavailable<span className="mt-2 block text-sm font-normal text-white/70">This photo could not be loaded. Close and try again, or re-add the photo from Edit order.</span></p>
          : /* eslint-disable-next-line @next/next/no-img-element */
            <img src={photo.src} alt={photo.alt} onError={() => setFailed(true)} className="max-h-[calc(100dvh-5rem)] max-w-full object-contain" />}
      </div>}
      <button type="button" autoFocus onClick={() => setPhoto(null)} aria-label="Close photo"
        className="fixed right-3 top-[max(0.75rem,env(safe-area-inset-top))] z-10 flex min-h-12 items-center gap-2 rounded-full bg-white px-5 text-base font-bold text-black shadow-lg">
        ✕ Close
      </button>
    </dialog>
  )
}
