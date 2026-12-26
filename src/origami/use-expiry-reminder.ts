import { sendNotification } from '@tauri-apps/plugin-notification'
import { useEffect, useRef } from 'react'
import { useTranslation } from 'react-i18next'

import { useProfiles } from '@/hooks/use-profiles'
import { useAppRefreshers } from '@/providers/app-data-context'
import { origamiRefreshUsage } from '@/services/cmds'
import { showNotice } from '@/services/notice-service'
import { fetchProfilesIntoCache } from '@/services/profiles'

import { getClockSkew, useClockSkew } from './clock-skew'
import { explainSubscriptionError } from './errors'
import { type Reminder, remindOnce, reminderFor } from './expiry-reminder'
import { daysLeft } from './subscription-status'

const SENT_KEY = 'origami.expiryReminders'
const CHECK_INTERVAL_MS = 60 * 60 * 1000

const readSent = (): string[] => {
  try {
    const parsed = JSON.parse(localStorage.getItem(SENT_KEY) ?? '[]')
    return Array.isArray(parsed) ? parsed : []
  } catch {
    return []
  }
}

const markSent = (keys: string[]) => {
  try {
    // Older periods are irrelevant once renewed, so a short list is enough.
    const next = [
      ...readSent().filter((item) => !keys.includes(item)),
      ...keys,
    ].slice(-12)
    localStorage.setItem(SENT_KEY, JSON.stringify(next))
  } catch {
    // Without storage the reminder may repeat on the next start.
  }
}

const BODIES = {
  soon: 'origami.reminder.soon',
  lastDay: 'origami.reminder.lastDay',
  expired: 'origami.reminder.expired',
  onlyTelegram: 'origami.reminder.onlyTelegram',
} as const satisfies Record<Reminder, string>

/** The server answered, only without the subscription: the date on disk is the last there is. */
const isGone = (error: unknown) => {
  const reason = explainSubscriptionError(error)
  return (
    reason === 'origami.errors.notFound' ||
    reason === 'origami.errors.forbidden'
  )
}

/** Reminds about the end of the subscription: in the app and as a system notification. */
export const useExpiryReminder = () => {
  const { t, i18n } = useTranslation()
  const { current } = useProfiles()
  const { refreshAll } = useAppRefreshers()

  const skew = useClockSkew()
  const uid = current?.uid
  const expire = current?.extra?.expire
  const busyRef = useRef(false)
  // Another subscription was chosen while the look at the previous one still ran.
  const againRef = useRef(false)

  const check = async () => {
    if (!current || !uid) return
    if (busyRef.current) {
      againRef.current = true
      return
    }
    busyRef.current = true
    try {
      await remindOnce({
        item: current,
        // Read anew each time: the refresh in between may find out that the clock is wrong.
        stageOf: (item) => reminderFor(item, Date.now(), getClockSkew()),
        refresh: async () => {
          try {
            const renewed = await origamiRefreshUsage(uid)
            const profiles = await fetchProfilesIntoCache()
            if (renewed) await refreshAll()
            return profiles?.items?.find((item) => item.uid === uid)
          } catch (error) {
            return isGone(error) ? current : undefined
          }
        },
        readSent,
        markSent,
        show: (item, stage) => {
          const count = daysLeft(item.extra?.expire ?? 0, Date.now())
          const form = new Intl.PluralRules(i18n.language).select(count)
          const days = t(`origami.home.subscription.days.${form}` as never, {
            count,
          }) as string
          const body = t(BODIES[stage], { days })

          showNotice.info(body, 10000)
          try {
            sendNotification({ title: t('origami.reminder.title'), body })
          } catch {
            // The in-app notice above is enough when system notifications are off.
          }
        },
      })
    } catch (error) {
      console.warn('[expiry-reminder] the look failed:', error)
    } finally {
      busyRef.current = false
      if (againRef.current) {
        againRef.current = false
        void checkRef.current()
      }
    }
  }
  const checkRef = useRef(check)
  useEffect(() => {
    checkRef.current = check
  })

  useEffect(() => {
    if (!uid || !expire) return
    void checkRef.current()
    const timer = window.setInterval(
      () => void checkRef.current(),
      CHECK_INTERVAL_MS,
    )
    return () => window.clearInterval(timer)
  }, [uid, expire, skew])
}
