import type { ClockSkew } from './clock-skew'
import type { LinkState } from './link-state'

const DAY_MS = 24 * 60 * 60 * 1000

export type ExpiryStage = 'soon' | 'lastDay' | 'expired'

const msLeft = (expire: number, now: number) => expire * 1000 - now

/**
 * Whole days left until `expire` (unix seconds), never below zero. Counted down, like the panel does
 * in the announce line on the same screen, so the two never differ; 0 means less than a day.
 */
export const daysLeft = (expire: number, now: number) =>
  Math.max(0, Math.floor(msLeft(expire, now) / DAY_MS))

/** Reminder stage: 3 days or less, the last day, or already over. */
export const expiryStage = (
  expire: number | undefined,
  now: number,
): ExpiryStage | null => {
  if (!expire) return null
  const left = msLeft(expire, now)
  if (left <= 0) return 'expired'
  if (left <= DAY_MS) return 'lastDay'
  if (left <= 3 * DAY_MS) return 'soon'
  return null
}

/**
 * The stage to tell people about, or nothing while the computer's clock is ahead: by such a clock a
 * paid subscription looks ended, and the clock is what needs fixing.
 */
export const stageByClock = (
  expire: number | undefined,
  now: number,
  skew: ClockSkew | null,
) => (skew === 'ahead' ? null : expiryStage(expire, now))

/** What the first screen says about the subscription it has just added. */
export const addedStage = (
  expire: number | undefined,
  now: number,
  skew: ClockSkew | null,
): 'paid' | 'expired' | 'undated' => {
  if (!expire || skew === 'ahead') return 'undated'
  return expiryStage(expire, now) === 'expired' ? 'expired' : 'paid'
}

export const RENEW_DAYS = 7

/** «Продлить» shows only near the end: a year-long or endless subscription does not need it. */
export const needsRenew = (expire: number | undefined, now: number) =>
  !!expire && msLeft(expire, now) <= RENEW_DAYS * DAY_MS

// Renew links lead to our cabinet and bot, so other providers' subscriptions go without them.
export const isOrigami = (url?: string | null) => /origamivpn/i.test(url ?? '')

// Plans and trials are counted in gigabytes; the Telegram-only days get a few megabytes a day.
const SMALLEST_PLAN = 1024 ** 3

/** The date stands a week ahead for Telegram alone, whatever passes at the moment. */
export const hasTelegramDays = (
  item: IProfileItem | undefined,
  now: number,
) => {
  const total = item?.extra?.total ?? 0
  return (
    needsRenew(item?.extra?.expire, now) &&
    isOrigami(item?.url) &&
    total > 0 &&
    total < SMALLEST_PLAN
  )
}

/**
 * After the end the panel moves the date a week ahead for Telegram alone. It shows in the size of the
 * traffic limit and in what passes; further from the end the latter is taken for trouble on the way,
 * not for an unpaid subscription.
 */
export const inGrace = (
  link: LinkState,
  item: IProfileItem | undefined,
  now: number,
) =>
  hasTelegramDays(item, now) ||
  (link === 'onlyTelegram' && needsRenew(item?.extra?.expire, now))

/** The limit is used up: the servers refuse everything, and another server does not help. */
export const outOfTraffic = (item: IProfileItem | undefined) => {
  const { upload = 0, download = 0, total = 0 } = item?.extra ?? {}
  return total > 0 && upload + download >= total
}

/** One reminder per stage for each paid period; renewing changes `expire` and resets it. */
export const reminderKey = (
  uid: string,
  expire: number,
  stage: ExpiryStage | 'onlyTelegram',
) => `${uid}:${expire}:${stage}`
