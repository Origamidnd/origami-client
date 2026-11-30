import { useTranslation } from 'react-i18next'

import { useClockSkew } from '../clock-skew'
import { Gl } from '../ui/icons'

/** Stays while the computer's clock is off: it goes away once the subscription sees it right. */
export const ClockPlate = () => {
  const { t } = useTranslation()
  const skew = useClockSkew()
  if (!skew) return null

  return (
    <section
      className="a3-frame a3-notice is-warn"
      role="alert"
      aria-label={t('origami.home.clock.label')}
    >
      <span className="a3-notice__who">
        <Gl name="bang" />
        {t('origami.home.clock.who')}
      </span>
      <div className="a3-notice__txt">
        {skew === 'ahead'
          ? t('origami.notices.clockAhead')
          : t('origami.notices.clockBehind')}
      </div>
    </section>
  )
}
