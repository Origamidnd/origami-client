import { useState } from 'react'
import { useTranslation } from 'react-i18next'

import { useProfiles } from '@/hooks/use-profiles'

import { openSupportChat } from '../support-chat'
import { Ic } from '../ui/icons'

const DISMISSED_KEY = 'origami.dismissedAnnounce'

const readDismissed = () => {
  try {
    return localStorage.getItem(DISMISSED_KEY)
  } catch {
    return null
  }
}

/** Message from me, taken from the `announce` subscription header; docks into the Home strip. */
export const AnnouncePlate = () => {
  const { t } = useTranslation()
  const { current } = useProfiles()
  const [dismissed, setDismissed] = useState(readDismissed)
  const text = current?.announce

  if (!text || text === dismissed) return null

  const dismiss = () => {
    setDismissed(text)
    try {
      localStorage.setItem(DISMISSED_KEY, text)
    } catch {
      // Without storage the message comes back on the next start.
    }
  }

  return (
    <section
      className="a3-frame a3-notice"
      role="region"
      aria-label={t('origami.home.announce.label')}
    >
      <span className="a3-notice__who">{t('origami.home.announce.who')}</span>
      <div className="a3-notice__txt">
        {text}{' '}
        {current?.support && (
          <button
            type="button"
            className="a3-link"
            onClick={() => void openSupportChat(current.support!)}
          >
            {t('origami.home.announce.support')}
          </button>
        )}
      </div>
      <div className="a3-notice__acts">
        <button
          type="button"
          className="a3-iconbtn"
          aria-label={t('origami.home.announce.dismiss')}
          title={t('origami.home.announce.dismiss')}
          onClick={dismiss}
        >
          <Ic name="x" />
        </button>
      </div>
    </section>
  )
}
