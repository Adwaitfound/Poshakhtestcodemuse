import type { ImgHTMLAttributes } from 'react'

export default function CatalogueImage({ signedSrc, src, onError, ...props }: ImgHTMLAttributes<HTMLImageElement> & { signedSrc?: string }) {
  return <img {...props} key={signedSrc || src} src={signedSrc || src} onError={event => {
    // A long-open/background tab can outlive its signed link. Retry through the
    // authenticated endpoint, which issues a fresh link, before reporting failure.
    if (signedSrc && src && event.currentTarget.getAttribute('src') === signedSrc) {
      event.currentTarget.src = src
      return
    }
    onError?.(event)
  }} />
}
