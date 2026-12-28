import { supabase } from './supabase'

const listeners = new Set<() => void>()
let channel: ReturnType<typeof supabase.channel> | null = null
let timer: ReturnType<typeof setTimeout> | null = null

function scheduleRefresh() {
  if (timer) clearTimeout(timer)
  timer = setTimeout(() => {
    timer = null
    if (document.visibilityState === 'visible') listeners.forEach(refresh => refresh())
  }, 300)
}

export function subscribeTailorFloorChanges(refresh: () => void) {
  listeners.add(refresh)
  if (!channel) {
    let connected = false
    channel = supabase.channel('tailor-floor-changes')
      .on('broadcast', { event: 'changed' }, scheduleRefresh)
      .subscribe(status => {
        if (status === 'SUBSCRIBED') {
          if (connected) scheduleRefresh()
          connected = true
        } else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT') {
          console.warn('Tailor Floor live sync disconnected; background polling remains active.')
        }
      })
  }
  return () => {
    listeners.delete(refresh)
    if (listeners.size || !channel) return
    if (timer) clearTimeout(timer)
    timer = null
    void supabase.removeChannel(channel)
    channel = null
  }
}

export function notifyTailorFloorChanged({ refreshSelf = true } = {}) {
  if (refreshSelf) scheduleRefresh()
  if (!channel) return
  // Only an invalidation hint is broadcast; each device fetches its own authorized data.
  void channel.send({ type: 'broadcast', event: 'changed', payload: {} })
    .then(status => {
      if (status !== 'ok') console.warn('Tailor Floor change notification was not delivered; background polling remains active.')
    })
    .catch((error: unknown) => console.warn('Tailor Floor change notification failed; background polling remains active.', error))
}
