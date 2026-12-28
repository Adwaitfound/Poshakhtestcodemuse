import { useCallback, useEffect, useRef, useState } from 'react'

export interface TailorDocument {
  id: string
  [key: string]: unknown
}
export interface TailorSetup {
  tailors: string[]
  products: Array<{ name: string; image: string | null }>
}
export interface TailorSnapshot {
  revision: number
  ledger: TailorDocument[]
  tasks: TailorDocument[]
  setup: TailorSetup
}
export interface TailorOperation {
  collection: 'ledger' | 'priority_tasks' | 'config'
  id: string
  kind: 'set' | 'update' | 'delete'
  data?: Record<string, unknown>
}
interface PendingSave {
  requestId: string
  expectedRevision: number
  operations: TailorOperation[]
  onSaved: () => void
}

export function useTailorReplicaStorage(onSnapshot: (snapshot: TailorSnapshot) => void) {
  const [loading, setLoading] = useState(true)
  const [loaded, setLoaded] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [hasPendingSave, setHasPendingSave] = useState(false)
  const revision = useRef<number | null>(null)
  const pending = useRef<PendingSave | null>(null)
  const locked = useRef(false)
  const active = useRef(true)
  const acceptSnapshot = useRef(onSnapshot)
  acceptSnapshot.current = onSnapshot

  const accept = useCallback((snapshot: TailorSnapshot) => {
    if (!active.current) return
    revision.current = snapshot.revision
    acceptSnapshot.current(snapshot)
    setLoaded(true)
  }, [])
  const refresh = useCallback(async () => {
    if (locked.current || pending.current) return
    locked.current = true
    try {
      const response = await fetch('/api/tailor-replica', { credentials: 'include', cache: 'no-store' })
      const body = await response.json()
      if (!response.ok) throw new Error(body.error || 'Could not load Tailor Floor.')
      accept(body)
      setError('')
    } catch (error) {
      if (active.current) setError(error instanceof Error ? error.message : 'Could not load Tailor Floor.')
    } finally {
      locked.current = false
      if (active.current) setLoading(false)
    }
  }, [accept])

  const send = useCallback(async (save: PendingSave) => {
    locked.current = true
    setSaving(true)
    setError('')
    try {
      const response = await fetch('/api/tailor-replica', {
        method: 'POST', credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'commit', requestId: save.requestId, expectedRevision: save.expectedRevision, operations: save.operations }),
      })
      const body = await response.json()
      if (!response.ok) {
        if (response.status < 500) {
          pending.current = null
          setHasPendingSave(false)
        }
        throw new Error(body.error || 'Save was not confirmed.')
      }
      accept(body)
      pending.current = null
      setHasPendingSave(false)
      if (active.current) save.onSaved()
      return true
    } catch (error) {
      if (active.current) setError(error instanceof Error ? error.message : 'Save was not confirmed. Retry the pending save.')
      return false
    } finally {
      locked.current = false
      if (active.current) setSaving(false)
    }
  }, [accept])
  const commit = useCallback(async (operations: TailorOperation[], onSaved: () => void = () => {}) => {
    if (locked.current) return false
    if (pending.current) {
      setError('A previous save is unconfirmed. Use Retry pending save before making another change.')
      return false
    }
    if (revision.current === null) {
      setError('Load the server workspace before saving.')
      return false
    }
    const save = { requestId: crypto.randomUUID(), expectedRevision: revision.current, operations, onSaved }
    pending.current = save
    setHasPendingSave(true)
    return send(save)
  }, [send])
  const retry = useCallback(async () => {
    if (pending.current && !locked.current) await send(pending.current)
  }, [send])
  useEffect(() => {
    active.current = true
    void refresh()
    return () => { active.current = false }
  }, [refresh])
  return { loading, loaded, saving, error, refresh, commit, retry, hasPendingSave }
}
