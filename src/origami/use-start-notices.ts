import { sendNotification } from '@tauri-apps/plugin-notification'
import { useEffect, useRef } from 'react'
import { useTranslation } from 'react-i18next'

import {
  origamiTakeStartNotices,
  origamiTakeTurnedOffAtStart,
} from '@/services/cmds'
import { showNotice } from '@/services/notice-service'

/**
 * What the start had to do by itself: turn the VPN off because its service is gone after an update,
 * or put a damaged settings file back from its copy. Said in a system notification too, since the
 * app often starts into the tray.
 */
export const useStartNotices = () => {
  const { t } = useTranslation()
  const askedRef = useRef(false)

  useEffect(() => {
    if (askedRef.current) return
    askedRef.current = true
    const say = (title: string, body: string) => {
      showNotice.warning(body, 15000)
      try {
        sendNotification({ title, body })
      } catch {
        // The in-app notice above is enough when system notifications are off.
      }
    }
    origamiTakeTurnedOffAtStart()
      .then((turnedOff) => {
        if (turnedOff)
          say(t('origami.turnedOff.title'), t('origami.turnedOff.body'))
      })
      .catch(() => {
        // Home shows the VPN as off and why in any case.
      })
    origamiTakeStartNotices()
      .then((notices) => {
        for (const notice of notices)
          say(
            t('origami.startNotice.title'),
            t(`origami.startNotice.${notice}`),
          )
      })
      .catch(() => {
        // Only a message: the files themselves are already back.
      })
  }, [t])
}
