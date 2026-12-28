export function scannerCameraError(error: unknown, browserPermissionGranted = false): string {
  const detail = typeof error === 'string' ? error
    : error instanceof Error ? `${error.name}: ${error.message}` : 'Unknown camera error'
  if (/NotAllowedError|PermissionDeniedError|permission denied|permission dismissed/i.test(detail)) {
    if (browserPermissionGranted) {
      return 'Chrome reports that this site already has camera permission, but live camera access is still blocked. Check Android Settings > Apps > Chrome > Permissions > Camera and Android Quick Settings > Camera access. Close other camera/scanner tabs, then tap Retry camera. You can also use Scan with phone camera photo below.'
    }
    return 'Camera access was denied or blocked. On Android Chrome: tap the site controls beside the address, open Permissions, and allow Camera. Also check Android Settings > Apps > Chrome > Permissions > Camera and Android Quick Settings > Camera access. Then tap Retry camera, or use Scan with phone camera photo below. If this page is inside another app, open it directly in Chrome.'
  }
  if (/NotReadableError|TrackStartError|could not start video|could not start.*source|device.*in use/i.test(detail)) {
    return 'The camera could not start. Close other camera/scanner apps and other scanning tabs, then tap Retry camera.'
  }
  if (/NotFoundError|DevicesNotFoundError|OverconstrainedError|ConstraintNotSatisfiedError/i.test(detail)) {
    return 'No usable camera was found. Check that the device camera is enabled, then tap Retry camera. You can also use a physical scanner or type the barcode.'
  }
  if (/SecurityError|secure context|HTTPS/i.test(detail)) {
    return 'Camera scanning requires a secure page. Open https://app.poshakhfabrics.com directly in Chrome; a phone accessing a computer over plain HTTP cannot use the camera.'
  }
  return `Camera unavailable: ${detail}. Check camera access in your browser and device settings, then tap Retry camera. You can still type a barcode or use a physical scanner.`
}
