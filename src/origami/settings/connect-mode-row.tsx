import { useTranslation } from 'react-i18next'

import { showNotice } from '@/services/notice-service'

import { type ConnectMode, useConnection } from '../home/use-connection'

const MODES: ConnectMode[] = ['tun', 'proxy']

/** What goes through the VPN. The whole computer suits nearly everyone, so Home does not ask. */
export const ConnectModeRow = () => {
  const { t } = useTranslation()
  const { shownMode: mode, changeMode, tunNeedsService } = useConnection()
  const title = t('origami.home.mode.short')
  const hint =
    mode === 'proxy'
      ? t('origami.home.mode.proxyHint')
      : tunNeedsService
        ? t('origami.home.mode.tunServiceHint')
        : t('origami.home.mode.tunHint')
  return (
    <div className="a3-srow">
      <div className="a3-srow__t">
        <b>{title}</b>
        <span className="a3-meta">{hint}</span>
      </div>
      <div className="a3-srow__c">
        <div className="a3-seg" role="radiogroup" aria-label={title}>
          {MODES.map((id) => (
            <button
              key={id}
              type="button"
              role="radio"
              aria-checked={mode === id}
              onClick={() =>
                void changeMode(id).catch((error) => showNotice.error(error))
              }
            >
              {t(`origami.home.mode.${id}`)}
            </button>
          ))}
        </div>
      </div>
    </div>
  )
}
