import { useSyncExternalStore } from 'react'

import {
  origamiAnswerForeignLink,
  origamiGetForeignLink,
} from '@/services/cmds'

let host: string | null = null
const listeners = new Set<() => void>()

const setHost = (next: string | null) => {
  host = next
  listeners.forEach((listener) => listener())
}

export const useForeignLink = () =>
  useSyncExternalStore(
    (listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    () => host,
  )

/** Any web page can open a link to its own server: nothing is added before the person agrees. */
export const askAboutForeignLink = async () =>
  setHost(await origamiGetForeignLink().catch(() => null))

export const answerForeignLink = async (accept: boolean) => {
  const asked = host
  setHost(null)
  if (asked) await origamiAnswerForeignLink(asked, accept)
}
