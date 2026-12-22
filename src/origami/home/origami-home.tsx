import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { BaseErrorBoundary } from '@/components/base'
import { useProfiles } from '@/hooks/use-profiles'
import { showNotice } from '@/services/notice-service'
import { openExternalUrl } from '@/utils/open-external-url'

import { useExpertMode } from '../expert-mode'
import { useLinkState } from '../link-state'
import { ORIGAMI_LINKS } from '../links'
import { expiryStage, inGrace } from '../subscription-status'
import { Ic } from '../ui/icons'
import { useBackToRule, useDirectMode } from '../use-core-mode'
import { useNow } from '../use-now'
import { useWelcomeHeld } from '../welcome-hold'

import { AnnouncePlate } from './announce-plate'
import { AutostartOffer } from './autostart-offer'
import { CheckPanel } from './check-panel'
import { ClockPlate } from './clock-plate'
import { connectUnlessCancelled } from './connect-flow'
import { CraneMark } from './crane-mark'
import { bandTone, craneState, homeState, type HomeState } from './home-state'
import { ServerFrame } from './server-plate'
import { SubscriptionFrame } from './subscription-frame'
import { type ConnectMode, useConnection } from './use-connection'
import { useOpenServers } from './use-open-servers'
import { Welcome } from './welcome'

// Long words take the smaller size so the band keeps its height in every state.
const LONG_WORD = 12

const ModeBar = () => {
  const { t } = useTranslation()
  const { mode, changeMode, tunNeedsService } = useConnection()
  const modes: { id: ConnectMode; label: string }[] = [
    { id: 'proxy', label: t('origami.home.mode.proxy') },
    { id: 'tun', label: t('origami.home.mode.tun') },
  ]
  return (
    <div className="a3-modebar">
      <span className="a3-meta" id="a3-mode-label">
        {t('origami.home.mode.short')}
      </span>
      <div className="a3-seg" role="radiogroup" aria-labelledby="a3-mode-label">
        {modes.map((item) => (
          <button
            key={item.id}
            type="button"
            role="radio"
            aria-checked={mode === item.id}
            title={
              item.id === 'tun'
                ? tunNeedsService
                  ? t('origami.home.mode.tunServiceHint')
                  : t('origami.home.mode.tunHint')
                : t('origami.home.mode.proxyHint')
            }
            onClick={() =>
              void changeMode(item.id).catch((error) => showNotice.error(error))
            }
          >
            {item.label}
          </button>
        ))}
      </div>
    </div>
  )
}

const StateFrame = ({
  state,
  busy,
  onToggle,
  onCancel,
}: {
  state: HomeState
  busy: boolean
  onToggle: () => void
  onCancel: () => void
}) => {
  const { t } = useTranslation()
  const expert = useExpertMode()
  const { mode, tunNeedsService, isLoading, disconnect, connected } =
    useConnection()
  const openServers = useOpenServers()
  const backToRule = useBackToRule()
  const needsService = !expert && mode === 'tun' && tunNeedsService

  const word = t(`origami.home.state.${state}`)
  const line =
    state === 'off' && needsService
      ? t('origami.home.service.missing')
      : t(`origami.home.state.${state}Line`)

  const off = () => void disconnect().catch((error) => showNotice.error(error))

  const main = (() => {
    switch (state) {
      case 'off':
        return (
          <button
            type="button"
            className="a3-btn a3-btn--lg a3-btn--primary"
            disabled={isLoading}
            onClick={onToggle}
          >
            <Ic name="power" />
            {t('origami.home.state.connect')}
          </button>
        )
      case 'connecting':
        return (
          <button
            type="button"
            className="a3-btn a3-btn--lg"
            onClick={onCancel}
          >
            {t('origami.home.state.cancel')}
          </button>
        )
      case 'disconnecting':
        return (
          <button
            type="button"
            className="a3-btn a3-btn--lg"
            disabled
            aria-busy="true"
          >
            <Ic name="power" />
            {t('origami.home.state.disconnecting')}
          </button>
        )
      case 'down':
        return (
          <button
            type="button"
            className="a3-btn a3-btn--lg a3-btn--primary"
            onClick={openServers}
          >
            <Ic name="chev" />
            {t('origami.home.state.pickServer')}
          </button>
        )
      case 'direct':
        return (
          <button
            type="button"
            className="a3-btn a3-btn--lg a3-btn--primary"
            onClick={() =>
              void backToRule().catch((error) => showNotice.error(error))
            }
          >
            <Ic name="refresh" />
            {t('origami.home.state.backToRule')}
          </button>
        )
      case 'onlyTelegram':
      case 'expired':
        return (
          <button
            type="button"
            className="a3-btn a3-btn--lg a3-btn--primary"
            onClick={() => void openExternalUrl(ORIGAMI_LINKS.cabinet)}
          >
            <Ic name="card" />
            {t('origami.home.state.renew')}
          </button>
        )
      default:
        return (
          <button
            type="button"
            className="a3-btn a3-btn--lg"
            disabled={busy}
            onClick={onToggle}
          >
            <Ic name="power" />
            {t('origami.home.state.disconnect')}
          </button>
        )
    }
  })()

  return (
    <section
      className="a3-frame a3-status"
      data-tone={bandTone(state)}
      aria-label={t('origami.home.state.label')}
    >
      <div className="a3-band">
        <CraneMark state={craneState(state)} />
        <div className="a3-band__t">
          <h1
            className={`a3-state-word${word.length > LONG_WORD ? ' is-long' : ''}`}
            aria-live="polite"
          >
            {word}
          </h1>
          <p className="a3-state-line">{line}</p>
          {expert && <ModeBar />}
          <div className="a3-power-row">
            {main}
            {(state === 'down' ||
              state === 'direct' ||
              state === 'onlyTelegram' ||
              (state === 'expired' && connected)) && (
              <button
                type="button"
                className="a3-btn a3-btn--quiet"
                onClick={off}
              >
                {t('origami.home.state.turnOff')}
              </button>
            )}
            {state === 'expired' && !connected && (
              <button
                type="button"
                className="a3-btn a3-btn--quiet"
                disabled={busy || isLoading}
                onClick={onToggle}
              >
                {t('origami.home.state.connect')}
              </button>
            )}
          </div>
        </div>
      </div>
      <hr className="a3-dbl" />
      <CheckPanel state={state} />
    </section>
  )
}

const TUN_GRACE_MS = 10 * 1000

/** True for the first seconds without the network adapter. */
const useTunGrace = (missing: boolean) => {
  const [over, setOver] = useState(false)
  useEffect(() => {
    if (!missing) return
    const timer = window.setTimeout(() => setOver(true), TUN_GRACE_MS)
    return () => {
      window.clearTimeout(timer)
      setOver(false)
    }
  }, [missing])
  return missing && !over
}

// Asked after the first connection, not above the button on the very first start.
const AutostartGate = () => {
  const { connected } = useConnection()
  return connected ? <AutostartOffer /> : null
}

const Home = () => {
  const { connected, connect, undoConnect, disconnect } = useConnection()
  const direct = useDirectMode()
  const link = useLinkState()
  const { current } = useProfiles()
  const now = useNow()
  // The core was asked to connect or disconnect and has not answered yet.
  const [pending, setPending] = useState<'on' | 'off' | null>(null)
  const cancelRef = useRef(false)

  const expired =
    current?.type === 'remote' &&
    expiryStage(current.extra?.expire, now) === 'expired'
  const tunGrace = useTunGrace(connected && link === 'noTun')
  const expire = current?.type === 'remote' ? current.extra?.expire : undefined
  // Without an end near, what does not pass is trouble with one address: people browse as before.
  const unpaid = link !== 'onlyTelegram' || inGrace(link, expire, now)
  const state = homeState({
    connected,
    pending,
    link: unpaid ? link : 'ok',
    expired,
    direct,
    tunGrace,
  })

  const toggle = async () => {
    const turningOn = !connected
    cancelRef.current = false
    setPending(turningOn ? 'on' : 'off')
    try {
      if (turningOn) {
        await connectUnlessCancelled({
          connect,
          cancelled: () => cancelRef.current,
          turnOff: undoConnect,
        })
      } else {
        await disconnect()
      }
    } catch (error) {
      showNotice.error(error)
    } finally {
      setPending(null)
    }
  }

  return (
    <div className="a3-home">
      <StateFrame
        state={state}
        busy={pending !== null}
        onToggle={() => void toggle()}
        onCancel={() => {
          // Connected already, and the adapter is what it waits for: just off.
          if (pending === null) return void toggle()
          cancelRef.current = true
          setPending('off')
        }}
      />
      <div className="a3-facts">
        <ServerFrame state={state} />
        <SubscriptionFrame />
      </div>
      <div className="a3-strip">
        <ClockPlate />
        <AnnouncePlate />
        <AutostartGate />
      </div>
    </div>
  )
}

const OrigamiHomePage = () => {
  const { profiles, current } = useProfiles()
  // After a link is added the first launch stays for "Подписка добавлена" until "Включить VPN".
  const held = useWelcomeHeld()
  const needsSubscription = held || (!!profiles && current?.type !== 'remote')

  return (
    <BaseErrorBoundary>
      <div className="a3-page a3-page--fit">
        {needsSubscription ? <Welcome /> : <Home />}
      </div>
    </BaseErrorBoundary>
  )
}

export default OrigamiHomePage
