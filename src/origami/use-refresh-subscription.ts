import { useLockFn } from 'ahooks'
import { useEffect, useRef, useState } from 'react'

import { useProfiles } from '@/hooks/use-profiles'
import { useAppRefreshers } from '@/providers/app-data-context'
import { updateProfile } from '@/services/cmds'
import { mutate } from '@/services/mutate'
import { showNotice } from '@/services/notice-service'

import { explainSubscriptionError } from './errors'

const DONE_MS = 2000

/**
 * Downloads a subscription again, the current one unless another is given; shared by Home, Servers
 * and the subscription page.
 */
export const useRefreshSubscription = (item?: IProfileItem) => {
  const { current, mutateProfiles } = useProfiles()
  const { refreshAll } = useAppRefreshers()
  const [updating, setUpdating] = useState(false)
  // A moment of "Обновлено" on the button itself instead of a notice.
  const [done, setDone] = useState(false)
  const doneTimerRef = useRef<ReturnType<typeof setTimeout>>(undefined)
  const target = item ?? current

  useEffect(() => () => clearTimeout(doneTimerRef.current), [])

  const refresh = useLockFn(async () => {
    const uid = target?.uid
    if (!uid) return
    setUpdating(true)
    try {
      await mutate(() => updateProfile(uid, target.option ?? undefined), {
        id: `update-profile:${uid}`,
        errorNotice: false,
      })
      await mutateProfiles()
      await refreshAll()
      setDone(true)
      clearTimeout(doneTimerRef.current)
      doneTimerRef.current = setTimeout(() => setDone(false), DONE_MS)
    } catch (error) {
      const reason = explainSubscriptionError(error)
      if (reason) showNotice.error(reason)
      else showNotice.error(error)
    } finally {
      setUpdating(false)
    }
  })

  return {
    refresh,
    updating,
    done,
    canRefresh: target?.type === 'remote',
  }
}
