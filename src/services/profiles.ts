import { closeAllConnections } from 'tauri-plugin-mihomo-api'

import { getProfiles, patchProfilesConfig } from '@/services/cmds'
import { mutate } from '@/services/mutate'
import { showNotice } from '@/services/notice-service'
import {
  fetchCacheData,
  revalidateQuery,
  setCacheData,
} from '@/services/query-client'

export const profilesQueryKey = ['getProfiles'] as const

export const fetchProfilesIntoCache = () =>
  fetchCacheData(profilesQueryKey, getProfiles)

interface ProfileSwitchOptions {
  /** Said instead of the usual words once the switch is done. */
  notice?: { key: string; params: Record<string, unknown> }
  /** Nobody pressed "Use" to press it again: a core that is still starting is waited for. */
  waitForCore?: boolean
}

interface ProfileSwitchRequest extends ProfileSwitchOptions {
  profile: string
  force: boolean
}

interface ProfileSwitchSnapshot {
  profile: string
  showProgress: boolean
}

const PROFILE_SWITCH_LOADING_DELAY = 400
const CORE_WAIT_MS = 45 * 1000
const CORE_WAIT_STEP_MS = 500
const subscribers = new Set<() => void>()
let snapshot: ProfileSwitchSnapshot | null = null
let queued: ProfileSwitchRequest | null = null

export const getProfileSwitch = () => snapshot

export const subscribeProfileSwitch = (subscriber: () => void) => {
  subscribers.add(subscriber)
  return () => {
    subscribers.delete(subscriber)
  }
}

const publish = (next: ProfileSwitchSnapshot | null) => {
  snapshot = next
  subscribers.forEach((subscriber) => subscriber())
}

async function runSwitches(current: string | null | undefined) {
  const loadingTimer = setTimeout(() => {
    if (snapshot) publish({ ...snapshot, showProgress: true })
  }, PROFILE_SWITCH_LOADING_DELAY)
  const giveUpAt = Date.now() + CORE_WAIT_MS

  try {
    while (queued) {
      const request: ProfileSwitchRequest = queued
      const { profile, force, notice, waitForCore } = request
      queued = null
      if (!force && profile === current) continue

      const result = await mutate(
        () => patchProfilesConfig({ current: profile }),
        {
          id: 'patch-profiles-config',
          errorNotice: false,
          onFulfilled: (outcome) => {
            if (outcome.status === 'valid') {
              void setCacheData<IProfilesConfig>(profilesQueryKey, (cached) =>
                cached ? { ...cached, current: profile } : cached,
              )
            }
          },
        },
      ).catch((error) => {
        showNotice.error(error, 4000)
        return null
      })

      const outcome = result?.value
      if (outcome?.status !== 'valid') {
        const fresh = await fetchProfilesIntoCache().catch(() => undefined)
        current = fresh?.current
        if (
          outcome?.status === 'busy' &&
          waitForCore &&
          Date.now() < giveUpAt
        ) {
          await new Promise((resolve) => setTimeout(resolve, CORE_WAIT_STEP_MS))
          queued ??= request
          continue
        }
        if (outcome?.status === 'busy' && !queued) {
          showNotice.info(
            'profiles.page.feedback.notifications.switchBusy',
            2000,
          )
        }
        continue
      }

      current = profile
      void revalidateQuery(['getRuntimeLogs']).catch(() => {})
      void mutate(() => closeAllConnections(), {
        id: 'close-all-connections',
        errorNotice: false,
      }).catch(() => {})

      if (!queued && notice) {
        showNotice.success(notice.key, notice.params, 6000)
      } else if (!queued) {
        showNotice.success(
          'profiles.page.feedback.notifications.profileSwitched',
          1000,
        )
      }
    }
  } finally {
    clearTimeout(loadingTimer)
    publish(null)
  }
}

export const selectProfile = (
  profile: string,
  force: boolean,
  current: string | null | undefined,
  options: ProfileSwitchOptions = {},
) => {
  const previous = snapshot
  if (previous ? previous.profile === profile : !force && current === profile)
    return

  queued = { profile, force, ...options }
  if (previous?.profile !== profile) {
    publish({ profile, showProgress: previous?.showProgress ?? false })
  }
  if (!previous) void runSwitches(current)
}
