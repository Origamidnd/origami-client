import { useSyncExternalStore } from 'react'

import { origamiTakeNewSubscription } from '@/services/cmds'
import { showNotice } from '@/services/notice-service'
import { fetchProfilesIntoCache, selectProfile } from '@/services/profiles'

import { getLinkState, type LinkState } from '../link-state'
import { expiryStage, inGrace, outOfTraffic } from '../subscription-status'

/** `none`: it only joins the list. */
type Plan = 'switch' | 'ask' | 'none'

const isOver = (item: IProfileItem, link: LinkState, now: number) =>
  item.type === 'remote' &&
  (expiryStage(item.extra?.expire, now) === 'expired' ||
    inGrace(link, item, now) ||
    outOfTraffic(item))

/** The server of a subscription as the person should see it, or nothing for a file. */
export const hostOf = (item: IProfileItem) => {
  try {
    return item.url ? new URL(item.url).host : undefined
  } catch {
    return undefined
  }
}

/** Only our own server is trusted to take the place of a subscription without a question. */
export const isOurs = (item: IProfileItem) =>
  /^https:\/\/sub\.origamivpn\.pro(:\d+)?\//.test(item.url ?? '')

/** What to do with a subscription that was just added next to the one in use. */
export const planFor = (
  current: IProfileItem | undefined,
  added: IProfileItem | undefined,
  link: LinkState,
  now: number,
): Plan => {
  if (!current || !added || current.uid === added.uid) return 'none'
  // The link is about the one in use and says nothing about the new one.
  if (isOver(added, 'ok', now)) return 'none'
  if (isOver(current, link, now)) return isOurs(added) ? 'switch' : 'ask'
  // The same link once more: there is nothing to choose between.
  return current.url && current.url === added.url ? 'none' : 'ask'
}

export interface SubscriptionChoice {
  current: IProfileItem
  added: IProfileItem
}

let choice: SubscriptionChoice | null = null
const listeners = new Set<() => void>()

const setChoice = (next: SubscriptionChoice | null) => {
  choice = next
  listeners.forEach((listener) => listener())
}

export const closeSubscriptionChoice = () => setChoice(null)

export const useSubscriptionChoice = () =>
  useSyncExternalStore(
    (listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    () => choice,
  )

export const nameOf = (item: IProfileItem) => item.name || 'OrigamiVPN'

/** Switches to the new subscription, asks about it, or does neither; says which. */
export const settleNewSubscription = async (uid: string): Promise<Plan> => {
  const profiles = await fetchProfilesIntoCache()
  const find = (wanted?: string | null) =>
    profiles?.items?.find((item) => item.uid === wanted)
  const current = find(profiles?.current)
  const added = find(uid)
  const plan = planFor(current, added, getLinkState(), Date.now())
  if (!current || !added) return plan
  if (plan === 'switch') {
    selectProfile(uid, false, current.uid, {
      waitForCore: true,
      notice: {
        key: 'origami.newSubscription.switched',
        params: { name: nameOf(added) },
      },
    })
  }
  if (plan === 'ask') setChoice({ current, added })
  return plan
}

/** The same for one that came by a link; the backend gives it out once. */
export const settleLinkSubscription = async () => {
  const uid = await origamiTakeNewSubscription().catch(() => null)
  if (!uid) return
  const plan = await settleNewSubscription(uid).catch(() => 'none')
  if (plan === 'none')
    showNotice.success(
      'shared.feedback.notifications.importSubscriptionSuccess',
    )
}
