import {
  PowerSettingsNewRounded,
  PriorityHighRounded,
  RefreshRounded,
  WifiOffRounded,
} from '@mui/icons-material'
import { Button, IconButton } from '@mui/material'
import dayjs from 'dayjs'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useNavigate } from 'react-router'

import { BasePage } from '@/components/base'
import { CurrentProxyCard } from '@/components/home/current-proxy-card'
import { useProfiles } from '@/hooks/use-profiles'
import { useTrafficData } from '@/hooks/use-traffic-data'
import { useVisibility } from '@/hooks/use-visibility'
import { showNotice } from '@/services/notice-service'
import { requestService } from '@/services/service-request'
import { openExternalUrl } from '@/utils/open-external-url'

import { useExpertMode } from '../expert-mode'
import { formatBytes, formatSpeed } from '../format-bytes'
import { useLinkState } from '../link-state'
import { ORIGAMI_LINKS } from '../links'
import { daysLeft, expiryStage, needsRenew } from '../subscription-status'
import { useRefreshSubscription } from '../use-refresh-subscription'
import { useUsageRefresh } from '../use-usage-refresh'

import { AnnouncePlate } from './announce-plate'
import { AutostartOffer } from './autostart-offer'
import { CheckPlate } from './check-plate'
import { ClockPlate } from './clock-plate'
import { ServerPlate } from './server-plate'
import { type ConnectMode, useConnection } from './use-connection'
import { useOpenServers } from './use-open-servers'
import { Welcome } from './welcome'

// Current speed sits at the foot of the subscription plate, next to the traffic used so far; the
// connect plate keeps only the button.
const SpeedRow = () => {
  const { t } = useTranslation()
  const visible = useVisibility()
  const {
    response: { data: traffic },
  } = useTrafficData({ enabled: visible })

  return (
    <div className="o-speed">
      <div>
        <div className="o-label">{t('origami.home.speed.down')}</div>
        <div className="o-mono o-value">{formatSpeed(traffic?.down ?? 0)}</div>
      </div>
      <div>
        <div className="o-label">{t('origami.home.speed.up')}</div>
        <div className="o-mono o-value">{formatSpeed(traffic?.up ?? 0)}</div>
      </div>
    </div>
  )
}

const ConnectPlate = () => {
  const { t } = useTranslation()
  const expert = useExpertMode()
  const {
    mode,
    connected,
    isLoading,
    tunNeedsService,
    connect,
    disconnect,
    changeMode,
  } = useConnection()

  // Connecting or disconnecting: the button shows a turning ring until the core answers.
  const [busy, setBusy] = useState(false)

  const run = (action: () => Promise<void>) =>
    action().catch((error) => showNotice.error(error))

  const toggle = async () => {
    setBusy(true)
    try {
      await run(connected ? disconnect : connect)
    } finally {
      setBusy(false)
    }
  }

  const modes: { id: ConnectMode; label: string }[] = [
    { id: 'proxy', label: t('origami.home.mode.proxy') },
    { id: 'tun', label: t('origami.home.mode.tun') },
  ]

  const link = useLinkState()
  const { current } = useProfiles()
  const openServers = useOpenServers()
  const [now] = useState(() => Date.now())
  // An ended subscription leaves only Telegram open, so the link check passes: say why the rest
  // does not work before anything else.
  const expired =
    current?.type === 'remote' &&
    expiryStage(current.extra?.expire, now) === 'expired'
  const trouble =
    connected && !busy
      ? expired
        ? 'expired'
        : link !== 'ok'
          ? link
          : null
      : null
  const state = busy ? 'busy' : trouble ? 'trouble' : connected ? 'on' : 'off'
  const PowerIcon =
    trouble === 'noInternet'
      ? WifiOffRounded
      : trouble
        ? PriorityHighRounded
        : PowerSettingsNewRounded
  // Without the service the button opens its installation first, so say so.
  const needsService = !expert && mode === 'tun' && tunNeedsService

  return (
    <section className="o-plate o-connect">
      <button
        type="button"
        className={`o-power is-${state}`}
        disabled={isLoading || busy}
        aria-pressed={connected}
        aria-label={
          connected
            ? t('origami.home.state.disconnect')
            : t('origami.home.state.connect')
        }
        // In trouble the button shows "!" or a crossed Wi-Fi, which reads as "fix it"; it still
        // turns the VPN off, so the pointer says so.
        title={
          connected
            ? t('origami.home.state.disconnect')
            : t('origami.home.state.connect')
        }
        onClick={toggle}
      >
        <PowerIcon className="o-power__icon" />
      </button>
      <div className="o-power__caption" aria-live="polite">
        <div className={`o-power__state is-${state}`}>
          {busy
            ? connected
              ? t('origami.home.state.disconnecting')
              : t('origami.home.state.connecting')
            : trouble
              ? t(`origami.home.state.${trouble}`)
              : connected
                ? t('origami.home.state.on')
                : t('origami.home.state.off')}
        </div>
        <div className="o-hint">
          {trouble
            ? t(`origami.home.state.${trouble}Hint`)
            : connected
              ? t('origami.home.state.onHint')
              : needsService
                ? t('origami.home.state.offHintService')
                : t('origami.home.state.offHint')}
        </div>
        {trouble === 'down' && (
          <Button variant="contained" size="small" onClick={openServers}>
            {t('origami.home.state.pickServer')}
          </Button>
        )}
      </div>
      {expert && (
        <div
          className="o-seg"
          role="radiogroup"
          aria-label={t('origami.home.mode.label')}
        >
          {modes.map((item) => (
            <button
              key={item.id}
              type="button"
              role="radio"
              aria-checked={mode === item.id}
              className={mode === item.id ? 'is-on' : undefined}
              onClick={() => run(() => changeMode(item.id))}
            >
              {item.label}
            </button>
          ))}
        </div>
      )}
      {expert ? (
        <p className="o-hint">
          {mode === 'tun'
            ? tunNeedsService
              ? t('origami.home.mode.tunServiceHint')
              : t('origami.home.mode.tunHint')
            : t('origami.home.mode.proxyHint')}
        </p>
      ) : (
        needsService &&
        !isLoading && (
          <div className="o-service-warn" role="alert">
            <p>{t('origami.home.service.missing')}</p>
            <Button
              variant="outlined"
              size="small"
              onClick={() =>
                requestService({
                  reason: 'tunNeedsService',
                  restore: { enable_tun_mode: true },
                })
              }
            >
              {t('origami.home.service.install')}
            </Button>
          </div>
        )
      )}
    </section>
  )
}

const pluralDays = (
  count: number,
  language: string,
  t: (key: string, o?: object) => string,
) => {
  const form = new Intl.PluralRules(language).select(count)
  return t(`origami.home.subscription.days.${form}`, { count })
}

const SubscriptionPlate = () => {
  const { t, i18n } = useTranslation()
  const navigate = useNavigate()
  const { current } = useProfiles()
  const [now] = useState(() => Date.now())
  const { refresh, updating } = useRefreshSubscription()
  useUsageRefresh(current)

  if (!current || current.type !== 'remote') {
    return (
      <section className="o-plate o-sub">
        <div className="o-label">{t('origami.home.subscription.title')}</div>
        <p className="o-hint">{t('origami.home.subscription.empty')}</p>
        <Button
          variant="contained"
          fullWidth
          onClick={() => navigate('/profile')}
        >
          {t('origami.home.subscription.add')}
        </Button>
      </section>
    )
  }

  const extra = current.extra
  const expire = extra?.expire ? dayjs(extra.expire * 1000) : null
  const left = extra?.expire ? daysLeft(extra.expire, now) : null
  const used = (extra?.upload ?? 0) + (extra?.download ?? 0)
  const total = extra?.total ?? 0
  const share = total > 0 ? Math.min(100, (used / total) * 100) : null
  const stage = expiryStage(extra?.expire, now)

  return (
    <section className={`o-plate o-sub${stage ? ` o-sub--${stage}` : ''}`}>
      <div className="o-sub__head">
        <div className="o-label">{t('origami.home.subscription.title')}</div>
        {current.updated ? (
          <span className="o-hint">
            {t('origami.home.subscription.updated', {
              time: dayjs(current.updated * 1000).fromNow(),
            })}
          </span>
        ) : null}
        <IconButton
          size="small"
          className={updating ? 'o-spin' : undefined}
          disabled={updating}
          aria-label={t('origami.home.subscription.refresh')}
          title={t('origami.home.subscription.refresh')}
          onClick={refresh}
        >
          <RefreshRounded fontSize="small" />
        </IconButton>
      </div>
      <div className="o-big">
        {stage === 'expired'
          ? t('origami.home.subscription.expired')
          : left === null
            ? t('origami.home.subscription.noExpire')
            : left === 0
              ? t('origami.home.subscription.lessThanDay')
              : pluralDays(left, i18n.language, t as never)}
      </div>
      {expire && (
        <div className="o-hint">
          {t('origami.home.subscription.until', {
            date: expire.format('DD.MM.YYYY'),
          })}
        </div>
      )}
      {share !== null && (
        <div className="o-meter" aria-hidden="true">
          <div style={{ width: `${share}%` }} />
        </div>
      )}
      <div className="o-mono o-hint">
        {total > 0
          ? t('origami.home.subscription.traffic', {
              used: formatBytes(used),
              total: formatBytes(total),
            })
          : t('origami.home.subscription.unlimited', {
              used: formatBytes(used),
            })}
      </div>
      {needsRenew(extra?.expire, now) && (
        <Button
          variant="contained"
          fullWidth
          onClick={() => void openExternalUrl(ORIGAMI_LINKS.cabinet)}
        >
          {t('origami.home.subscription.renew')}
        </Button>
      )}
      <SpeedRow />
    </section>
  )
}

// Asked after the first connection, not above the button on the very first start.
const AutostartGate = () => {
  const { connected } = useConnection()
  return connected ? <AutostartOffer /> : null
}

const OrigamiHomePage = () => {
  const { t } = useTranslation()
  const expert = useExpertMode()
  const { profiles, current } = useProfiles()
  const needsSubscription = !!profiles && current?.type !== 'remote'

  return (
    <BasePage title={t('layout.components.navigation.tabs.home')}>
      {needsSubscription ? (
        <div className="o-home">
          <Welcome />
        </div>
      ) : (
        <div className="o-home">
          <ClockPlate />
          <AnnouncePlate />
          <AutostartGate />
          <div className="o-home__grid">
            <ConnectPlate />
            <div className="o-home__side">
              <ServerPlate />
              <SubscriptionPlate />
            </div>
          </div>
          <CheckPlate />
          {expert && (
            <div className="o-home__server">
              <CurrentProxyCard />
            </div>
          )}
        </div>
      )}
    </BasePage>
  )
}

export default OrigamiHomePage
