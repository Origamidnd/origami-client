import dayjs from 'dayjs'
import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { useProfiles } from '@/hooks/use-profiles'
import { useProxiesData } from '@/providers/app-data-context'
import { getIpInfo } from '@/services/api'
import { cmdTestDelay } from '@/services/cmds'

import {
  createTurns,
  probeUntilSettled,
  serverPicks,
} from '../check/auto-check'
import { exitCountryName } from '../check/exit-country'
import { openSendDiagnostics } from '../check/send-diagnostics-store'
import { CHECK_TARGETS, isReachable } from '../check/targets'
import { useLinkState } from '../link-state'
import { diagnoseLink } from '../network-recovery'
import { Gl, Ic, type IconName } from '../ui/icons'

import { checkIsOutdated, type HomeState } from './home-state'
import { useConnection } from './use-connection'
import { useOpenService } from './use-open-servers'

interface ExitInfo {
  country: string
  asn: string
}

const AUTO_CHECK_DELAY_MS = 2000
// While the result says there is no internet, how often to look whether it is back.
const NO_INTERNET_RECHECK_MS = 15 * 1000

// Shown in the order of design A3; the check itself keeps the order diagnostics expect.
const SHOWN = ['youtube', 'instagram', 'telegram', 'chatgpt']
const ICONS: Record<string, IconName> = {
  youtube: 'play',
  instagram: 'camera',
  telegram: 'plane',
  chatgpt: 'spark',
}
const SHOWN_TARGETS = SHOWN.map((id) =>
  CHECK_TARGETS.find((target) => target.id === id),
).filter((target) => target !== undefined)

// While these are on screen a result taken earlier says nothing about now.
const WAITING: HomeState[] = [
  'off',
  'connecting',
  'disconnecting',
  'checking',
  'down',
  'noInternet',
  'conflict',
  'noTun',
  'noServers',
  'taken',
  'noTraffic',
  'direct',
]

const sleep = (ms: number) =>
  new Promise<void>((resolve) => window.setTimeout(resolve, ms))

/**
 * "Работает ли VPN": the lower part of the state frame. Checks popular services through the core
 * right after connecting and on demand, one row per service.
 */
export const CheckPanel = ({ state }: { state: HomeState }) => {
  const { t, i18n } = useTranslation()
  const { connected } = useConnection()
  const openService = useOpenService()
  const [running, setRunning] = useState(false)
  const [delays, setDelays] = useState<Record<string, number | undefined>>({})
  const [checkedAt, setCheckedAt] = useState<number | null>(null)
  const [exit, setExit] = useState<ExitInfo | null>(null)
  const [noInternet, setNoInternet] = useState(false)
  const wasConnectedRef = useRef(false)
  // Something may change while a check runs, and then it is the new check that counts.
  const [turns] = useState(createTurns)

  const forget = () => {
    turns.next()
    setRunning(false)
    setDelays({})
    setCheckedAt(null)
    setNoInternet(false)
  }

  const run = async (auto = false) => {
    const isLast = turns.next()
    setRunning(true)
    setDelays({})
    setNoInternet(false)
    try {
      // A manual check shows each service as it answers; the automatic one only its final try.
      const probe = () =>
        Promise.all(
          CHECK_TARGETS.map(async (target) => {
            const delay = await cmdTestDelay(target.url).catch(() => undefined)
            if (!auto && isLast())
              setDelays((prev) => ({ ...prev, [target.id]: delay }))
            return delay
          }),
        )
      const results = await probeUntilSettled(
        probe,
        auto,
        { now: () => Date.now(), sleep },
        isLast,
      )
      if (!isLast()) return
      if (auto) {
        setDelays(
          Object.fromEntries(
            CHECK_TARGETS.map((target, index) => [target.id, results[index]]),
          ),
        )
      }
      setCheckedAt(Date.now())
      // Every service failing says little: advice to change the server is wrong with no internet.
      if (!results.some((delay) => isReachable(delay))) {
        const offline = (await diagnoseLink()) === 'noInternet'
        if (!isLast()) return
        setNoInternet(offline)
        if (offline) {
          setExit(null)
          return
        }
      }
      const info = await getIpInfo().catch(() => null)
      if (!isLast()) return
      setExit(
        info
          ? {
              country: exitCountryName(info, i18n.language),
              asn: info.asn
                ? `AS${info.asn} ${info.asn_organization}`.trim()
                : '',
            }
          : null,
      )
    } finally {
      if (isLast()) setRunning(false)
    }
  }

  const runRef = useRef(run)
  const forgetRef = useRef(forget)
  useEffect(() => {
    runRef.current = run
    forgetRef.current = forget
  })

  // Check once right after connecting, and when Home opens with the VPN already on (the results do
  // not outlive the tab), so people see the result without pressing anything.
  useEffect(() => {
    const justConnected = connected && !wasConnectedRef.current
    if (wasConnectedRef.current && !connected) forgetRef.current()
    wasConnectedRef.current = connected
    if (!justConnected) return
    const timer = window.setTimeout(
      () => void runRef.current(true),
      AUTO_CHECK_DELAY_MS,
    )
    return () => window.clearTimeout(timer)
  }, [connected])

  // A result taken before an outage says nothing about now: while the link is down the rows wait,
  // and the check runs again once the link is back.
  const link = useLinkState()
  const wasLinkRef = useRef(link)
  useEffect(() => {
    const cameBack =
      link === 'ok' &&
      !['ok', 'unknown', 'checking'].includes(wasLinkRef.current)
    wasLinkRef.current = link
    if (cameBack && connected) void runRef.current(true)
  }, [link, connected])

  // The subscription ended or was renewed, or direct mode went away.
  const seenRef = useRef({ state, link })
  useEffect(() => {
    const was = seenRef.current
    seenRef.current = { state, link }
    if (connected && checkIsOutdated(was, seenRef.current))
      void runRef.current(true)
  }, [state, link, connected])

  // Another server or subscription: what was found is about the one before.
  const { proxyView } = useProxiesData()
  const { current } = useProfiles()
  const picks = proxyView
    ? `${current?.uid}\n${serverPicks(proxyView.groups)}`
    : null
  const wasPicksRef = useRef(picks)
  // Not cleared when the list goes away for a moment: the rows would wait for a check forever.
  const picksTimerRef = useRef<number>(undefined)
  useEffect(() => {
    if (!connected) window.clearTimeout(picksTimerRef.current)
    if (picks === null) return
    const changed =
      wasPicksRef.current !== null && wasPicksRef.current !== picks
    wasPicksRef.current = picks
    if (!changed || !connected) return
    forgetRef.current()
    window.clearTimeout(picksTimerRef.current)
    picksTimerRef.current = window.setTimeout(
      () => void runRef.current(true),
      AUTO_CHECK_DELAY_MS,
    )
  }, [picks, connected])
  useEffect(() => () => window.clearTimeout(picksTimerRef.current), [])

  useEffect(() => {
    if (!noInternet || !connected) return
    const timer = window.setInterval(() => {
      void diagnoseLink().then((verdict) => {
        if (verdict !== 'noInternet') void runRef.current(true)
      })
    }, NO_INTERNET_RECHECK_MS)
    return () => window.clearInterval(timer)
  }, [noInternet, connected])

  const waiting = WAITING.includes(state) || !connected
  const expired = state === 'expired' || state === 'onlyTelegram'
  const seen = !waiting && Object.keys(delays).length > 0
  const failed = SHOWN_TARGETS.filter(
    (target) =>
      delays[target.id] !== undefined && !isReachable(delays[target.id]),
  )
  const kind: 'idle' | 'running' | 'ok' | 'fail' | 'offline' = waiting
    ? 'idle'
    : running
      ? 'running'
      : !seen
        ? 'idle'
        : noInternet
          ? 'offline'
          : failed.length === 0
            ? 'ok'
            : 'fail'

  const summary = (() => {
    if (state === 'off' || state === 'disconnecting' || !connected)
      return t('origami.check.connectFirst')
    if (state === 'connecting' || state === 'checking')
      return t('origami.check.afterConnect')
    if (
      ['down', 'conflict', 'noTun', 'noServers', 'taken', 'noTraffic'].includes(
        state,
      )
    )
      return t('origami.check.afterLink')
    if (state === 'direct') return t('origami.check.afterDirect')
    if (state === 'noInternet') return t('origami.check.afterNetwork')
    if (kind === 'running') return t('origami.check.running')
    if (kind === 'idle') return t('origami.check.soon')
    if (kind === 'offline') return t('origami.check.noInternet')
    if (expired && kind === 'fail') return t('origami.check.onlyTelegram')
    return kind === 'ok'
      ? t('origami.check.allGood')
      : t('origami.check.someFailed')
  })()
  const mark =
    kind === 'ok' ? (
      <Gl name="check" className="a3-ok" />
    ) : kind === 'fail' || kind === 'offline' ? (
      <Gl name="cross" className="a3-danger" />
    ) : null

  return (
    <div className="a3-evidence">
      <div className="a3-ev-head" aria-live="polite">
        <span className="a3-ev-head__sum">
          {mark}
          {summary}
        </span>
        {checkedAt && seen && !running && (
          <span className="a3-meta">
            {t('origami.check.checkedAt', {
              time: dayjs(checkedAt).format('HH:mm'),
            })}
          </span>
        )}
      </div>
      <ul className="a3-checks">
        {SHOWN_TARGETS.map((target) => {
          const delay = delays[target.id]
          const has = !waiting && target.id in delays
          const rowKind = waiting
            ? 'idle'
            : !has
              ? running
                ? 'wait'
                : 'idle'
              : isReachable(delay)
                ? 'ok'
                : 'fail'
          return (
            <li key={target.id} className={`a3-chk is-${rowKind}`}>
              <span className="a3-chk__nm">
                <Ic name={ICONS[target.id] ?? 'globe'} />
                {target.name}
              </span>
              <span className="a3-chk__rs">
                {rowKind === 'idle' && t('origami.check.notYet')}
                {rowKind === 'wait' && t('origami.check.checking')}
                {rowKind === 'ok' && (
                  <>
                    <Gl name="check" />
                    {t('origami.check.opens')}
                  </>
                )}
                {rowKind === 'fail' && (
                  <>
                    <Gl name="cross" />
                    <span>
                      {expired
                        ? t('origami.check.needsSubscription')
                        : t('origami.check.unreachable')}
                    </span>
                    {!expired && !noInternet && (
                      <button
                        type="button"
                        className="a3-link"
                        aria-label={t('origami.check.otherServerFor', {
                          name: target.name,
                        })}
                        onClick={() => openService(target.group)}
                      >
                        {t('origami.check.otherServer')}
                      </button>
                    )}
                  </>
                )}
              </span>
            </li>
          )
        })}
      </ul>
      {kind === 'fail' && !expired && (
        <p className="a3-meta a3-ev-hint">{t('origami.check.tryOther')}</p>
      )}
      {kind === 'offline' && (
        <p className="a3-meta a3-ev-hint">
          {t('origami.check.noInternetHint')}
        </p>
      )}
      {connected && !waiting && (
        <div className="a3-ev-actions">
          <button
            type="button"
            className="a3-btn a3-btn--sm"
            aria-disabled={running}
            aria-busy={running}
            onClick={() => {
              if (!running) void run()
            }}
          >
            <Ic name="refresh" className={running ? 'a3-spin' : undefined} />
            {running
              ? t('origami.check.running')
              : checkedAt
                ? t('origami.check.again')
                : t('origami.check.run')}
          </button>
          {!running && (kind === 'fail' || kind === 'offline') && (
            <button
              type="button"
              className="a3-btn a3-btn--quiet"
              onClick={() =>
                openSendDiagnostics({ delays, exit: exit ?? undefined })
              }
            >
              <Ic name="send" />
              {t('origami.check.diagnostics')}
            </button>
          )}
        </div>
      )}
    </div>
  )
}
