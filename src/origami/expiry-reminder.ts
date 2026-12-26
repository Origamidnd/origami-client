import type { ClockSkew } from './clock-skew'
import type { LinkState } from './link-state'
import {
  type ExpiryStage,
  inGrace,
  reminderKey,
  stageByClock,
} from './subscription-status'

/** `onlyTelegram`: the end has passed, and the date now stands a week ahead for Telegram alone. */
export type Reminder = ExpiryStage | 'onlyTelegram'

export const reminderFor = (
  item: IProfileItem | undefined,
  link: LinkState,
  now: number,
  skew: ClockSkew | null,
): Reminder | null => {
  const stage = stageByClock(item?.extra?.expire, now, skew)
  if (stage === null || stage === 'expired') return stage
  // What passes tells the last paid days from the Telegram ones.
  if (link === 'unknown' || link === 'checking') return null
  return inGrace(link, item, now) ? 'onlyTelegram' : stage
}

/**
 * Shows a reminder that is due and was not shown yet. The date on disk may be from before a renewal
 * on the phone, so a fresh one is asked first; without an answer the reminder waits for the next look.
 */
export const remindOnce = async ({
  item,
  stageOf,
  refresh,
  readSent,
  markSent,
  show,
}: {
  item: IProfileItem
  stageOf: (item: IProfileItem) => Reminder | null
  refresh: () => Promise<IProfileItem | undefined>
  readSent: () => string[]
  markSent: (keys: string[]) => void
  show: (item: IProfileItem, stage: Reminder) => void
}) => {
  const due = (of: IProfileItem) => {
    const stage = stageOf(of)
    const expire = of.extra?.expire
    if (!stage || !of.uid || !expire) return null
    const key = reminderKey(of.uid, expire, stage)
    if (readSent().includes(key)) return null
    // The end of the Telegram days is the same end: it is not told twice.
    return {
      stage,
      keys:
        stage === 'onlyTelegram'
          ? [key, reminderKey(of.uid, expire, 'expired')]
          : [key],
    }
  }
  if (!due(item)) return
  const fresh = await refresh()
  const now = fresh && due(fresh)
  if (!fresh || !now) return
  markSent(now.keys)
  show(fresh, now.stage)
}
