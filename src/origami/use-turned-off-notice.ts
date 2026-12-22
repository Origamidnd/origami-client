import { sendNotification } from '@tauri-apps/plugin-notification'
import { useEffect, useRef } from 'react'
import { useTranslation } from 'react-i18next'

import { origamiTakeTurnedOffAtStart } from '@/services/cmds'
import { showNotice } from '@/services/notice-service'

/**
 * The VPN was on, and its service is gone after an update: the app starts with the VPN off. Said in a
 * system notification too, since it often starts into the tray.
 */
export const useTurnedOffNotice = () => {
  const { t } = useTranslation()
  const askedRef = useRef(false)

  useEffect(() => {
    if (askedRef.current) return
    askedRef.current = true
    origamiTakeTurnedOffAtStart()
      .then((turnedOff) => {
        if (!turnedOff) return
        const body = t('origami.turnedOff.body')
        showNotice.warning(body, 15000)
        try {
          sendNotification({ title: t('origami.turnedOff.title'), body })
        } catch {
          // The in-app notice above is enough when system notifications are off.
        }
      })
      .catch(() => {
        // Home shows the VPN as off and why in any case.
      })
  }, [t])
}
