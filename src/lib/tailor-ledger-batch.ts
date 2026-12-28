export const MAX_BATCH_APPROVALS = 50

export type BatchApprovalResult =
  | { id: string; ok: true; document: Record<string, unknown> }
  | { id: string; ok: false; error: string }

export function parseBatchApprovalIds(value: unknown): string[] | string {
  if (!Array.isArray(value) || !value.length) return 'Select at least one entry to approve'
  const ids = Array.from(new Set(value.map(id => typeof id === 'string' ? id.trim() : '')))
  if (ids.some(id => !id)) return 'Invalid entry ID'
  if (ids.length > MAX_BATCH_APPROVALS) return `Approve up to ${MAX_BATCH_APPROVALS} entries at a time`
  return ids
}

// Each approval stays its own database transaction, so one failure never blocks or undoes the others.
export async function approveEach(
  ids: string[],
  approveOne: (id: string) => Promise<Record<string, unknown>>,
  concurrency = 3,
): Promise<BatchApprovalResult[]> {
  const results: BatchApprovalResult[] = new Array(ids.length)
  let next = 0
  const worker = async () => {
    while (next < ids.length) {
      const index = next++
      const id = ids[index]
      try {
        const document = { ...await approveOne(id) }
        delete document.imageUrls
        results[index] = { id, ok: true, document }
      } catch (error) {
        results[index] = { id, ok: false, error: (error as Error).message || 'Approval failed' }
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, ids.length) }, worker))
  return results
}
