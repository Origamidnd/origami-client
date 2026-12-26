import { useMediaQuery } from '@mui/material'
import { useLockFn } from 'ahooks'
import dayjs from 'dayjs'
import { useEffect, useMemo, useReducer, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useLocation, useNavigate } from 'react-router'

import { BaseErrorBoundary } from '@/components/base'
import { useProfiles } from '@/hooks/use-profiles'
import { useProxySelection } from '@/hooks/use-proxy-selection'
import { useVerge } from '@/hooks/use-verge'
import { useAppRefreshers, useProxiesData } from '@/providers/app-data-context'
import { origamiUnresolvedServers } from '@/services/cmds'
import delayManager from '@/services/delay'
import { showNotice } from '@/services/notice-service'
import { DEFAULT_DELAY_TIMEOUT } from '@/utils/delay'

import { ORIGAMI_LINKS } from '../links'
import { diagnoseLink } from '../network-recovery'
import { ReportDialog } from '../report/report-dialog'
import { OWN_GROUP } from '../routes/routes'
import { useSimpleMode } from '../simple-mode'
import { openSupportChat } from '../support-chat'
import { Ic } from '../ui/icons'
import { Ping as PingText } from '../ui/ping'
import type { FocusGroupState } from '../use-focus-group'
import { useRefreshSubscription } from '../use-refresh-subscription'

import {
  findSwitches,
  useApplySwitches,
  usePinnedVariants,
} from './auto-variant'
import { readCheckedAt, RECHECK_AFTER_MS, writeCheckedAt } from './checked-at'
import { countryLabel } from './country'
import { serviceTitle } from './model'
import { autoNodeOf, routeOf, type ServiceRoute } from './route'
import { serviceIcon } from './service-icons'
import { ServicePicker } from './service-picker'
import {
  buildServices,
  CHECK_KEY,
  isServer,
  memberName,
  readDelay,
  countriesOf,
  shortList,
  silentCountries,
  type Service,
} from './services'
import { splitServices } from './simple'
import { OwnRulesSheet, SimpleBoard } from './simple-ui'

// Servers the last check found with an address that does not resolve; kept across tab switches.
let unresolvedCache = new Set<string>()

const Ping = ({
  delay,
  checking,
  name,
}: {
  delay: number | null | undefined
  checking: boolean
  name?: string
}) => (
  <PingText
    delay={delay}
    checking={checking}
    noAddress={!!name && unresolvedCache.has(name)}
  />
)

/**
 * Servers tab: a board with a card per service, each opens its own picker; every service keeps its
 * own server. The stock groups page is the expert Groups tab.
 */
export const OrigamiServers = () => {
  const { t } = useTranslation()
  const { proxyView } = useProxiesData()
  const { refreshProxy } = useAppRefreshers()
  const { verge } = useVerge()
  const { current } = useProfiles()
  const location = useLocation()
  const navigate = useNavigate()
  const [, rerender] = useReducer((tick: number) => tick + 1, 0)
  const [checking, setChecking] = useState(false)
  const [checkedAt, setCheckedAt] = useState(readCheckedAt)
  const [reportOpen, setReportOpen] = useState(false)
  // What the last check found, next to its time instead of a notice; cleared by the next check.
  const [checkNote, setCheckNote] = useState<string | null>(null)
  const focus = (location.state as FocusGroupState | null)?.origamiFocusGroup
  // The service whose picker is open next to the list.
  const [open, setOpen] = useState<string | null>(null)
  const [ownRulesOpen, setOwnRulesOpen] = useState(false)
  const rowsRef = useRef(new Map<string, HTMLButtonElement>())
  const narrow = useMediaQuery('(max-width: 700px)')

  useEffect(() => delayManager.addGroupListener(CHECK_KEY, rerender), [])

  const services = useMemo(
    () => (proxyView ? buildServices(proxyView) : []),
    [proxyView],
  )
  const service = open
    ? services.find((item) => item.group.name === open)
    : undefined
  const simple = useSimpleMode()
  const split = useMemo(
    () => (proxyView ? splitServices(proxyView, services) : null),
    [proxyView, services],
  )
  const simpleOn = simple.enabled && !!split?.vpn.length

  // Focus goes back to the row the picker belonged to.
  const close = () => {
    const row = open ? rowsRef.current.get(open) : undefined
    setOpen(null)
    row?.focus({ preventScroll: true })
  }

  // Coming from the home screen with a service in mind opens its picker right away.
  useEffect(() => {
    if (!focus || services.length === 0) return
    const frame = requestAnimationFrame(() => {
      const row = rowsRef.current.get(focus)
      if (row) {
        row.scrollIntoView({ block: 'nearest' })
        setOpen(focus)
      } else if (simpleOn && focus === OWN_GROUP) {
        setOwnRulesOpen(true)
      }
      // Clear the state so returning to the page does not open it again.
      navigate(location.pathname, { replace: true, state: null })
    })
    return () => cancelAnimationFrame(frame)
  }, [focus, services.length, simpleOn, navigate, location.pathname])

  const { changeProxy } = useProxySelection({
    onSuccess: () => void refreshProxy(),
    onError: () => void refreshProxy(),
  })
  const applySwitches = useApplySwitches()
  const pinned = usePinnedVariants()

  const runCheck = useLockFn(async (list: Service[] = services) => {
    const seen = new Set<string>()
    const servers = list
      .flatMap((item) => item.servers)
      .filter((member) => {
        if (seen.has(memberName(member))) return false
        seen.add(memberName(member))
        return isServer(member)
      })
    if (servers.length === 0) return
    setChecking(true)
    setCheckNote(null)
    try {
      const moves = await findSwitches(servers, async (part) => {
        await delayManager.checkListDelay(
          part,
          CHECK_KEY,
          verge?.default_latency_timeout || DEFAULT_DELAY_TIMEOUT,
        )
        const { data } = await refreshProxy()
        return data ? buildServices(data) : list
      })
      const now = Date.now()
      writeCheckedAt(now)
      setCheckedAt(now)
      void applySwitches(moves)
      const names = servers.map(memberName)
      const silent = servers
        .filter((member) => readDelay(member) === null)
        .map(memberName)
      unresolvedCache = new Set(
        silent.length
          ? await origamiUnresolvedServers(silent).catch(() => [])
          : [],
      )
      if (names.length > 1 && silent.length === names.length) {
        const verdict = await diagnoseLink()
        showNotice.info(
          verdict === 'noInternet'
            ? 'origami.servers.checkedNoInternet'
            : 'origami.servers.checkedNoneAnswer',
        )
        return
      }
      // By country: one silent variant of a country that works is no news, the row shows it anyway.
      const joined = (items: string[]) => {
        const { shown, more } = shortList(items)
        return more
          ? t('origami.servers.checkedMore', {
              names: shown.join(', '),
              count: more,
            })
          : shown.join(', ')
      }
      const dead = silentCountries(names, silent)
      const noAddress = countriesOf(
        silent.filter((name) => unresolvedCache.has(name)),
      )
      if (noAddress.length) {
        setCheckNote(
          t('origami.servers.checkedNoAddress', {
            names: joined(noAddress),
            dead: dead.length
              ? t('origami.servers.checkedNoAddressDead', {
                  names: joined(dead),
                })
              : '',
          }),
        )
      } else if (dead.length) {
        setCheckNote(t('origami.servers.checkedSome', { names: joined(dead) }))
      } else {
        setCheckNote(t('origami.servers.checkedAll'))
      }
    } finally {
      setChecking(false)
    }
  })

  // New servers can come with the subscription, so they get their numbers right away.
  const { refresh, updating, done, canRefresh } = useRefreshSubscription()
  const refreshAndCheck = useLockFn(async () => {
    await refresh()
    // The list of this render is the one from before the update.
    const { data } = await refreshProxy()
    await runCheck(data ? buildServices(data) : undefined)
  })

  // Pick by fresh numbers: check again when the last check is old.
  const autoCheckedRef = useRef(false)
  useEffect(() => {
    if (autoCheckedRef.current || services.length === 0) return
    autoCheckedRef.current = true
    const last = readCheckedAt()
    if (!last || Date.now() - last > RECHECK_AFTER_MS) void runCheck()
  }, [services.length, runCheck])

  if (!proxyView || services.length === 0) {
    return (
      <BaseErrorBoundary>
        <div className="a3-page">
          <div className="a3-head">
            <div className="a3-head__t">
              <h1 className="a3-title">{t('origami.servers.title')}</h1>
              <p>{t('origami.home.server.none')}</p>
            </div>
          </div>
        </div>
      </BaseErrorBoundary>
    )
  }

  const ownRoutes = verge?.origami_routes?.length ?? 0

  // The notice waits for the core: a switch that failed must not read as done.
  const choose = async (item: Service, name: string) => {
    if (item.group.now === name) return
    const ok = await changeProxy(item.group.name, name, item.group.fixed)
    // Done shows in the picker itself (the tick moves); only a failure needs words.
    if (!ok) {
      showNotice.error('origami.servers.chooseFailed', {
        service: serviceTitle(item.group.name).title,
      })
    }
  }

  const routes = services.map((item) => routeOf(proxyView, item))

  const rulesText = ownRoutes
    ? t('origami.routes.count', { count: ownRoutes })
    : t('origami.routes.noneYet')

  const routeCell = (route: ServiceRoute) => {
    if (route.kind === 'rules')
      return <span className="a3-muted">{rulesText}</span>
    if (route.kind !== 'auto' && route.kind !== 'picked')
      return <span className="a3-muted">{t('origami.servers.directLong')}</span>
    const { code, name } = countryLabel(route.label)
    return (
      <>
        {code && <span className="a3-cc">{code}</span>}
        <span className="a3-lrow__cname">{name}</span>
        <span className="a3-lrow__how">
          ·{' '}
          {route.kind === 'auto'
            ? t('origami.servers.howAuto')
            : t('origami.servers.howPicked')}
        </span>
      </>
    )
  }

  const rowLabel = (item: Service, route: ServiceRoute) => {
    const title = serviceTitle(item.group.name).title
    if (route.kind === 'rules') return `${title}: ${rulesText}`
    if (route.kind !== 'auto' && route.kind !== 'picked')
      return `${title}: ${t('origami.servers.directLong')}`
    const ping =
      typeof route.delay === 'number'
        ? `, ${t('origami.ping.ms', { ms: route.delay })}`
        : ''
    return `${title}: ${t('origami.servers.viaVpn')}, ${countryLabel(route.label).name}${ping}`
  }

  const nowLine = (item: Service) => {
    const route = routeOf(proxyView, item)
    if (route.kind !== 'auto' && route.kind !== 'picked')
      return (
        <>
          <span className="a3-muted">{t('origami.servers.now')}</span>{' '}
          {t('origami.servers.directLong')}
        </>
      )
    const { code, name } = countryLabel(route.label)
    return (
      <>
        <span className="a3-muted">{t('origami.servers.now')}</span>{' '}
        {route.kind === 'auto' && `${t('origami.servers.nowAuto')} `}
        {code && <span className="a3-cc">{code}</span>}
        {name}
        {typeof route.delay === 'number' && (
          <>
            ,{' '}
            <span className="a3-num">
              {t('origami.ping.ms', { ms: route.delay })}
            </span>
          </>
        )}
      </>
    )
  }

  return (
    <BaseErrorBoundary>
      <div className="a3-page a3-page--fit">
        <div className="a3-col">
          <div className="a3-head" inert={narrow && !!open}>
            <div className="a3-head__t">
              <h1 className="a3-title">{t('origami.servers.title')}</h1>
              <p>
                {simpleOn
                  ? t('origami.simple.boardLead')
                  : t('origami.servers.boardLead')}
              </p>
            </div>
            <div className="a3-head__actions">
              {checkedAt && !checking && (
                <span className="a3-meta" role="status">
                  {t('origami.servers.checkedAt', {
                    time: dayjs(checkedAt).format('HH:mm'),
                  })}
                  {checkNote && ` · ${checkNote}`}
                </span>
              )}
              {canRefresh && (
                <button
                  type="button"
                  className="a3-btn a3-btn--quiet"
                  disabled={updating || checking}
                  onClick={() => void refreshAndCheck()}
                >
                  {updating
                    ? t('origami.servers.refreshingSub')
                    : done
                      ? t('origami.servers.refreshedSub')
                      : t('origami.servers.refreshSub')}
                </button>
              )}
              <button
                type="button"
                className="a3-btn"
                disabled={checking}
                aria-busy={checking}
                onClick={() => void runCheck()}
              >
                <Ic
                  name="refresh"
                  className={checking ? 'a3-spin' : undefined}
                />
                {checking
                  ? t('origami.servers.checking')
                  : t('origami.servers.check')}
              </button>
            </div>
          </div>

          {simpleOn && split ? (
            <SimpleBoard
              split={split}
              autoNode={
                split.vpn[0] ? autoNodeOf(proxyView, split.vpn[0]) : undefined
              }
              chosen={simple.country}
              checking={checking}
              onChoose={(country) =>
                void simple
                  .setCountry(country)
                  .catch((error) => showNotice.error(error))
              }
              onCheck={() => void runCheck()}
              onOwnRules={() => setOwnRulesOpen(true)}
              onByGroups={() =>
                void simple
                  .setEnabled(false)
                  .catch((error) => showNotice.error(error))
              }
            />
          ) : (
            <div className={`a3-servers${service ? ' is-open' : ''}`}>
              <div
                className="a3-frame a3-ledger"
                role="group"
                aria-label={t('origami.servers.services')}
                inert={narrow && !!open}
              >
                <div className="a3-lrow is-head" aria-hidden="true">
                  <span>{t('origami.servers.colService')}</span>
                  <span>{t('origami.servers.colRoute')}</span>
                  <span className="a3-lrow__ping">
                    {t('origami.servers.colPing')}
                  </span>
                </div>
                {services.map((item, index) => {
                  const name = item.group.name
                  const route = routes[index]
                  const title = serviceTitle(name).title
                  return (
                    <button
                      key={name}
                      ref={(node) => {
                        if (node) rowsRef.current.set(name, node)
                        else rowsRef.current.delete(name)
                      }}
                      type="button"
                      className="a3-lrow"
                      aria-expanded={open === name}
                      aria-label={rowLabel(item, route)}
                      onClick={() => setOpen(open === name ? null : name)}
                    >
                      <span className="a3-lrow__svc">
                        <Ic name={serviceIcon(name)} />
                        <span title={title}>{title}</span>
                      </span>
                      <span className="a3-lrow__route">{routeCell(route)}</span>
                      <span className="a3-lrow__ping">
                        {'delay' in route ? (
                          <Ping
                            delay={route.delay}
                            checking={checking}
                            name={route.name}
                          />
                        ) : (
                          <span className="a3-muted">-</span>
                        )}
                      </span>
                    </button>
                  )
                })}
              </div>
              {service && (
                <>
                  <button
                    type="button"
                    className="a3-scrim"
                    tabIndex={-1}
                    aria-label={t('origami.servers.close')}
                    onClick={close}
                  />
                  <ServicePicker
                    onClose={close}
                    nowLine={nowLine(service)}
                    service={service}
                    autoNode={autoNodeOf(proxyView, service)}
                    checking={checking}
                    pinned={pinned}
                    ping={(delay, name) => (
                      <Ping delay={delay} checking={checking} name={name} />
                    )}
                    onChoose={(name) => void choose(service, name)}
                  />
                </>
              )}
            </div>
          )}

          <p className="a3-meta a3-servers-foot" inert={narrow && !!open}>
            {simpleOn ? t('origami.simple.foot') : t('origami.servers.foot')}{' '}
            <button
              type="button"
              className="a3-link"
              onClick={() => setReportOpen(true)}
            >
              {t('origami.servers.report')}
            </button>{' '}
            {t('origami.servers.or')}{' '}
            <button
              type="button"
              className="a3-link"
              onClick={() =>
                void openSupportChat(current?.support ?? ORIGAMI_LINKS.support)
              }
            >
              {t('origami.servers.support')}
            </button>
            .
          </p>
        </div>
      </div>
      {simpleOn && ownRulesOpen && (
        <OwnRulesSheet onClose={() => setOwnRulesOpen(false)} />
      )}
      <ReportDialog open={reportOpen} onClose={() => setReportOpen(false)} />
    </BaseErrorBoundary>
  )
}
