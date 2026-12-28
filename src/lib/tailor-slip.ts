import QRCode from 'qrcode'

const PREFIX = 'PTC1'

export function tailorSlipCode(orderId: string, jobId: string): string {
  return `${PREFIX}:${encodeURIComponent(orderId)}:${encodeURIComponent(jobId)}`
}

export function parseTailorSlipCode(value: string): { orderId: string; jobId: string } | null {
  const parts = value.trim().split(':')
  if (parts.length !== 3 || parts[0].toUpperCase() !== PREFIX) return null
  try {
    const orderId = decodeURIComponent(parts[1]), jobId = decodeURIComponent(parts[2])
    return orderId && jobId ? { orderId, jobId } : null
  } catch { return null }
}

// Built synchronously as an SVG so the print view can lay out pages without waiting.
export function tailorSlipQrSvg(code: string): string {
  const { modules } = QRCode.create(code, { errorCorrectionLevel: 'M' })
  const size = modules.size, quiet = 2
  let path = ''
  for (let row = 0; row < size; row++) for (let col = 0; col < size; col++) {
    if (modules.get(row, col)) path += `M${col + quiet} ${row + quiet}h1v1h-1z`
  }
  const total = size + quiet * 2
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${total} ${total}" shape-rendering="crispEdges"><rect width="100%" height="100%" fill="#fff"/><path d="${path}" fill="#000"/></svg>`
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`
}
