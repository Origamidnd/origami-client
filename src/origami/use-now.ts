import { useSyncExternalStore } from 'react'

const EVERY_MS = 60 * 1000

let value = Date.now()
let timer: ReturnType<typeof setInterval> | undefined
const listeners = new Set<() => void>()

const refresh = () => {
  value = Date.now()
  listeners.forEach((listener) => listener())
}

/** The present time for what the screen counts by it, one timer for every reader. */
export const clock = {
  now: () => value,
  subscribe: (listener: () => void) => {
    if (listeners.size === 0) {
      value = Date.now()
      timer = setInterval(refresh, EVERY_MS)
      // The timers of a hidden window stand still.
      document.addEventListener('visibilitychange', refresh)
    }
    listeners.add(listener)
    return () => {
      listeners.delete(listener)
      if (listeners.size > 0) return
      clearInterval(timer)
      document.removeEventListener('visibilitychange', refresh)
    }
  },
}

/** Moves on once a minute, so a window left open does not keep showing yesterday's days. */
export const useNow = () => useSyncExternalStore(clock.subscribe, clock.now)
