export async function liveSubmissionId(tasks: { id: string; quantity?: string | number; startedAt?: string }[]) {
  const identity = tasks.map((task) => `${task.id}:${task.quantity}:${task.startedAt || ''}`).sort().join('|')
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(identity))
  return `live-${Array.from(new Uint8Array(hash), (byte) => byte.toString(16).padStart(2, '0')).join('')}`
}