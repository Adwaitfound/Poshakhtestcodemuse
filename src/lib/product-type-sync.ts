import { supabase } from './supabase'

const listeners = new Set<() => void>()
let channel: ReturnType<typeof supabase.channel> | null = null

function refreshVisible() {
  if (document.visibilityState === 'visible') listeners.forEach(refresh => refresh())
}

export function subscribeProductTypeChanges(refresh: () => void) {
  listeners.add(refresh)
  if (!channel) {
    let connected = false
    channel = supabase.channel('product-type-changes')
      .on('broadcast', { event: 'changed' }, refreshVisible)
      .subscribe(status => {
        if (status === 'SUBSCRIBED') {
          if (connected) refreshVisible()
          connected = true
        } else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT') {
          console.warn('Product type live sync disconnected; focus refresh and background polling remain active.')
        }
      })
  }
  return () => {
    listeners.delete(refresh)
    if (listeners.size || !channel) return
    void supabase.removeChannel(channel)
    channel = null
  }
}

export function notifyProductTypesChanged() {
  if (listeners.size) refreshVisible()
  if (!channel) return
  // Broadcast only invalidation; staff fetch the shared list with their own session.
  void channel.send({ type: 'broadcast', event: 'changed', payload: {} })
    .then(status => {
      if (status !== 'ok') console.warn('Product type update notification was not delivered; background refresh remains active.')
    })
    .catch((failure: unknown) => console.warn('Product type update notification failed; background refresh remains active.', failure))
}
