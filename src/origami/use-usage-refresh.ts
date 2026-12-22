import { useEffect, useReducer } from 'react'

import { useProfiles } from '@/hooks/use-profiles'
import { useVisibility } from '@/hooks/use-visibility'
import { useAppRefreshers } from '@/providers/app-data-context'
import { origamiRefreshUsage } from '@/services/cmds'

import { useLinkState, type LinkState } from './link-state'
import { expiryStage, inGrace, needsRenew } from './subscription-status'
import { useNow } from './use-now'

// Not on a timer and not on every look: a window left open all day asks nothing, and opening it
// again and again asks at most this often.
const MIN_GAP_MS = 30 * 60 * 1000
// Near the end and after it people pay and come back to see it work.
const RENEW_GAP_MS = 2 * 60 * 1000
// Less than the minute between looks, so none of them is skipped.
const SILENT_GAP_MS = 50 * 1000
const KEY = 'origami.usageCheckedAt'

const readCheckedAt = (uid: string) => {
  try {
    return Number(localStorage.getItem(`${KEY}.${uid}`)) || 0
  } catch {
    return 0
  }
}

const writeCheckedAt = (uid: string, at: number) => {
  try {
    localStorage.setItem(`${KEY}.${uid}`, String(at))
  } catch {
    // Without storage the next look asks again, still only when the screen opens.
  }
}

/** A full subscription update (`updatedAt`, unix seconds) brings the same numbers. */
export const usageIsDue = (
  checkedAt: number,
  updatedAt: number | undefined,
  now: number,
  expire?: number,
  silent = false,
) =>
  now - Math.max(checkedAt, (updatedAt ?? 0) * 1000) >=
  (silent ? SILENT_GAP_MS : needsRenew(expire, now) ? RENEW_GAP_MS : MIN_GAP_MS)

/** The subscription has ended, so a payment may come at any moment. */
export const awaitsPayment = (
  item: IProfileItem | undefined,
  link: LinkState,
  now: number,
) =>
  expiryStage(item?.extra?.expire, now) === 'expired' ||
  inGrace(link, item, now)

/** The VPN went silent, and only fresh numbers tell a used up limit from a dead server. */
export const mayBeOutOfTraffic = (
  item: IProfileItem | undefined,
  link: LinkState,
) => link === 'down' && (item?.extra?.total ?? 0) > 0

/**
 * Keeps the traffic numbers fresh when Home is opened or the window is shown. It asks for the numbers
 * alone: a real update would reload the core and start Auto over, cutting off whoever is playing.
 * Only a renewed subscription gets the real one, once: its servers may be new.
 */
export const useUsageRefresh = (item: IProfileItem | undefined) => {
  const visible = useVisibility()
  const { mutateProfiles } = useProfiles()
  const uid = item?.type === 'remote' ? item.uid : undefined
  const updated = item?.updated ?? undefined
  const expire = item?.extra?.expire
  const { refreshAll } = useAppRefreshers()
  const now = useNow()
  // An ended one is asked about while the window is open too: the payment is what it waits for.
  const link = useLinkState()
  const silent = mayBeOutOfTraffic(item, link)
  const waiting = silent || awaitsPayment(item, link, now) ? now : 0
  // Back from the browser, where people pay: the window was in sight all along.
  const [looks, look] = useReducer((n: number) => n + 1, 0)
  useEffect(() => {
    window.addEventListener('focus', look)
    return () => window.removeEventListener('focus', look)
  }, [])

  useEffect(() => {
    if (!visible || !uid) return
    const at = Date.now()
    if (!usageIsDue(readCheckedAt(uid), updated, at, expire, silent)) return
    // Written first, so a failing server is not asked again on every look.
    writeCheckedAt(uid, at)
    origamiRefreshUsage(uid)
      .then(async (renewed) => {
        await mutateProfiles()
        if (renewed) await refreshAll()
      })
      .catch(() => {
        // The numbers stay as they were until the next try.
      })
  }, [
    visible,
    uid,
    updated,
    expire,
    waiting,
    silent,
    looks,
    mutateProfiles,
    refreshAll,
  ])
}
