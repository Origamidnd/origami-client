import { useSyncExternalStore } from 'react'

import type { LinkState as KnownLinkState } from '@/services/bindings'
import { origamiGetLinkState } from '@/services/cmds'

/** `unknown`: the app has not answered this window yet, so nothing can be said about the link. */
export type LinkState = KnownLinkState | 'unknown'

const REREAD_MS = 2000

/**
 * What the background link watch (Rust) found while the VPN is on: traffic goes, the internet
 * itself is gone, or the internet is there but the VPN passes nothing. The window only shows it.
 */
let state: LinkState = 'unknown'
const listeners = new Set<(next: LinkState, previous: LinkState) => void>()

export const getLinkState = () => state

export const setLinkState = (next: LinkState) => {
  if (next === state) return
  const previous = state
  state = next
  listeners.forEach((listener) => listener(next, previous))
}

// Bumped by every event and read: an answer to an earlier question must not overwrite a newer one.
let version = 0

export const applyLinkEvent = (next: KnownLinkState) => {
  version += 1
  setLinkState(next)
}

/** For a window opened after the last change: the event about it went nowhere. */
export const readLinkState = (): Promise<void> => {
  version += 1
  const started = version
  return origamiGetLinkState()
    .then((next) => {
      if (version === started) setLinkState(next)
    })
    .catch(() => {
      setTimeout(() => {
        if (version === started) void readLinkState()
      }, REREAD_MS)
    })
}

export const onLinkStateChange = (
  listener: (next: LinkState, previous: LinkState) => void,
) => {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export const useLinkState = () =>
  useSyncExternalStore(
    onLinkStateChange,
    () => state,
    () => state,
  )
