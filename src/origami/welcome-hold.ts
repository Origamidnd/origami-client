import { useSyncExternalStore } from 'react'

// First launch keeps its screen for a moment after the subscription is added: "Подписка добавлена"
// with the "Включить VPN" button. Home shows the first launch while this is held, even though a
// subscription already exists; the hold ends with that button or when the screen is left.
let held = false
const listeners = new Set<() => void>()

export const setWelcomeHeld = (value: boolean) => {
  if (held === value) return
  held = value
  listeners.forEach((listener) => listener())
}

const subscribe = (listener: () => void) => {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export const useWelcomeHeld = () =>
  useSyncExternalStore(
    subscribe,
    () => held,
    () => held,
  )
