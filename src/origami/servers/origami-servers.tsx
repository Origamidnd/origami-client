import { CloudSyncRounded, RefreshRounded } from '@mui/icons-material'
import { Button, IconButton, useMediaQuery } from '@mui/material'
import { useLockFn } from 'ahooks'
import dayjs from 'dayjs'
import { useEffect, useMemo, useReducer, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useLocation, useNavigate } from 'react-router'

import { BasePage } from '@/components/base'
import { useProfiles } from '@/hooks/use-profiles'
import { useProxySelection } from '@/hooks/use-proxy-selection'
import { useVerge } from '@/hooks/use-verge'
import { useAppRefreshers, useProxiesData } from '@/providers/app-data-context'
import { origamiUnresolvedServers } from '@/services/cmds'
import delayManager from '@/services/delay'
import { showNotice } from '@/services/notice-service'
import type { ProxyNodeView, ProxyViewV1 } from '@/types/proxy-view'
import { DEFAULT_DELAY_TIMEOUT } from '@/utils/delay'

import { ORIGAMI_LINKS } from '../links'
import { diagnoseLink } from '../network-recovery'
import { PingBadge } from '../ping-badge'
import { ReportDialog } from '../report/report-dialog'
import { OWN_GROUP } from '../routes/routes'
import { openSupportChat } from '../support-chat'
import type { FocusGroupState } from '../use-focus-group'
import { useRefreshSubscription } from '../use-refresh-subscription'

import {
  pendingSwitches,
  useApplySwitches,
  usePinnedVariants,
} from './auto-variant'
import {
  fastestVariant,
  groupCountries,
  parseServerName,
  serviceTitle,
} from './model'
import { ServiceIcon } from './service-icon'
import { ServicePicker } from './service-picker'
import {
  buildServices,
  CHECK_KEY,
  isServer,
  memberName,
  readDelay,
  countriesOf,
  serverOptions,
  shortList,
  silentCountries,
  type Service,
} from './services'

const CHECKED_AT_KEY = 'origami.serversCheckedAt'
const RECHECK_AFTER_MS = 5 * 60 * 1000

const readCheckedAt = () => {
  try {
    const value = Number(localStorage.getItem(CHECKED_AT_KEY))
    return Number.isFinite(value) && value > 0 ? value : null
  } catch {
    return null
  }
}

const writeCheckedAt = (value: number) => {
  try {
    localStorage.setItem(CHECKED_AT_KEY, String(value))
  } catch {
    // Without storage the page simply checks again next time.
  }
}

const nodeByName = (view: ProxyViewV1, name: string) =>
  Object.values(view.records).find((record) => record.name === name)

const nodeDelay = (node: ProxyNodeView | undefined) => {
  if (!node) return undefined
  const fromCheck = delayManager.getFreshDelay(
    node.name,
    CHECK_KEY,
    node.history,
  )
  if (fromCheck > 0 && fromCheck < DEFAULT_DELAY_TIMEOUT) return fromCheck
  if (fromCheck === 0 || fromCheck >= DEFAULT_DELAY_TIMEOUT) return null
  const last = node.history.at(-1)?.delay
  return last === undefined ? undefined : last > 0 ? last : null
}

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
  <PingBadge
    delay={delay}
    checking={checking}
    noAddress={!!name && unresolvedCache.has(name)}
  />
)

type CardRoute =
  | { kind: 'rules' | 'none' | 'direct' }
  | {
      kind: 'auto' | 'picked'
      label: string
      delay: number | null | undefined
      name?: string
    }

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
  const focus = (location.state as FocusGroupState | null)?.origamiFocusGroup
  // The service whose picker is open, with the card it opens next to.
  const [open, setOpen] = useState<{
    name: string
    anchor: HTMLElement
  } | null>(null)
  const cardsRef = useRef(new Map<string, HTMLButtonElement>())
  const narrow = useMediaQuery('(max-width: 760px)')

  useEffect(() => delayManager.addGroupListener(CHECK_KEY, rerender), [])

  const services = useMemo(
    () => (proxyView ? buildServices(proxyView) : []),
    [proxyView],
  )
  const service = open
    ? services.find((item) => item.group.name === open.name)
    : undefined

  // Coming from the home screen with a service in mind opens its picker right away.
  useEffect(() => {
    if (!focus || services.length === 0) return
    const frame = requestAnimationFrame(() => {
      const anchor = cardsRef.current.get(focus)
      if (anchor) {
        anchor.scrollIntoView({ block: 'nearest' })
        setOpen({ name: focus, anchor })
      }
      // Clear the state so returning to the page does not open it again.
      navigate(location.pathname, { replace: true, state: null })
    })
    return () => cancelAnimationFrame(frame)
  }, [focus, services.length, navigate, location.pathname])

  const { changeProxy } = useProxySelection({
    onSuccess: () => void refreshProxy(),
    onError: () => void refreshProxy(),
  })
  const applySwitches = useApplySwitches()
  const pinned = usePinnedVariants()

  const runCheck = useLockFn(async () => {
    const seen = new Set<string>()
    const servers = services
      .flatMap((item) => item.servers)
      .filter((member) => {
        if (seen.has(memberName(member))) return false
        seen.add(memberName(member))
        return isServer(member)
      })
    if (servers.length === 0) return
    setChecking(true)
    try {
      await delayManager.checkListDelay(
        servers,
        CHECK_KEY,
        verge?.default_latency_timeout || DEFAULT_DELAY_TIMEOUT,
      )
      await refreshProxy()
      const now = Date.now()
      writeCheckedAt(now)
      setCheckedAt(now)
      applySwitches(pendingSwitches(services))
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
      const list = (items: string[]) => {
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
        showNotice.info('origami.servers.checkedNoAddress', {
          names: list(noAddress),
          dead: dead.length
            ? t('origami.servers.checkedNoAddressDead', { names: list(dead) })
            : '',
        })
      } else if (dead.length) {
        showNotice.info('origami.servers.checkedSome', { names: list(dead) })
      } else {
        showNotice.success('origami.servers.checkedAll')
      }
    } finally {
      setChecking(false)
    }
  })

  // New servers can come with the subscription, so they get their numbers right away.
  const { refresh, updating, canRefresh } = useRefreshSubscription()
  const refreshAndCheck = useLockFn(async () => {
    await refresh()
    await runCheck()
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
      <BasePage title={t('origami.servers.title')}>
        <p className="o-hint">{t('origami.home.server.none')}</p>
      </BasePage>
    )
  }

  const ownRoutes = verge?.origami_routes?.length ?? 0

  const autoNodeOf = (item: Service) =>
    item.auto?.now ? nodeByName(proxyView, item.auto.now) : undefined

  // The auto group may still point at a variant that went quiet while its country answers through
  // another one; the card then shows the country's answer, like the country rows do.
  const autoDelayOf = (item: Service) => {
    const node = autoNodeOf(item)
    const own = nodeDelay(node)
    if (own !== null || !node) return own
    const country = groupCountries(serverOptions(item)).find((option) =>
      option.variants.some((variant) => variant.name === node.name),
    )
    return country ? fastestVariant(country).delay : own
  }

  /** How a card reads: the rules count, Direct, Auto with its country, or a country picked by hand. */
  const routeOf = (item: Service): CardRoute => {
    const now = item.group.now
    if (item.group.name === OWN_GROUP) return { kind: 'rules' }
    if (!now) return { kind: 'none' }
    if (item.direct && now === item.direct.name) return { kind: 'direct' }
    if (item.auto && now === item.auto.name) {
      const node = autoNodeOf(item)
      return {
        kind: 'auto',
        label: node ? parseServerName(node.name, node.type).base : '',
        delay: autoDelayOf(item),
        name: node?.name,
      }
    }
    const node = nodeByName(proxyView, now)
    return {
      kind: 'picked',
      label: parseServerName(now, node?.type).base,
      delay: nodeDelay(node),
      name: now,
    }
  }

  // The notice waits for the core: a switch that failed must not read as done.
  const choose = async (item: Service, name: string, label: string) => {
    if (item.group.now === name) return
    const ok = await changeProxy(item.group.name, name, item.group.fixed)
    const title = serviceTitle(item.group.name).title
    if (ok) {
      showNotice.success('origami.servers.chosen', {
        service: title,
        server: label,
      })
    } else {
      showNotice.error('origami.servers.chooseFailed', { service: title })
    }
  }

  const routes = services.map(routeOf)
  const viaVpn = routes.filter(
    (route) => route.kind === 'auto' || route.kind === 'picked',
  ).length
  const viaDirect = routes.filter((route) => route.kind === 'direct').length

  return (
    <BasePage
      title={t('origami.servers.title')}
      header={
        <div className="o-srv__check">
          {/* A narrow window keeps the title readable: the actions turn into labelled icons. */}
          {narrow ? (
            <>
              <IconButton
                size="small"
                className={checking ? 'o-spin' : undefined}
                disabled={checking}
                aria-label={t('origami.servers.check')}
                title={t('origami.servers.check')}
                onClick={() => void runCheck()}
              >
                <RefreshRounded fontSize="small" />
              </IconButton>
              {canRefresh && (
                <IconButton
                  size="small"
                  disabled={updating || checking}
                  aria-label={t('origami.servers.refreshSub')}
                  title={t('origami.servers.refreshSub')}
                  onClick={() => void refreshAndCheck()}
                >
                  <CloudSyncRounded fontSize="small" />
                </IconButton>
              )}
            </>
          ) : (
            <>
              <Button
                variant="outlined"
                size="small"
                startIcon={<RefreshRounded fontSize="small" />}
                disabled={checking}
                onClick={() => void runCheck()}
              >
                {checking
                  ? t('origami.servers.checking')
                  : t('origami.servers.check')}
              </Button>
              {canRefresh && (
                <Button
                  variant="outlined"
                  size="small"
                  startIcon={<CloudSyncRounded fontSize="small" />}
                  disabled={updating || checking}
                  onClick={() => void refreshAndCheck()}
                >
                  {updating
                    ? t('origami.servers.refreshingSub')
                    : t('origami.servers.refreshSub')}
                </Button>
              )}
            </>
          )}
          {checkedAt && !checking && !narrow && (
            <span className="o-hint">
              {t('origami.servers.checkedAt', {
                time: dayjs(checkedAt).format('HH:mm'),
              })}
            </span>
          )}
        </div>
      }
    >
      <div className="o-srv">
        <div className="o-srv__lead">
          <span>
            <b>{t('origami.servers.boardLead')}</b>{' '}
            {t('origami.servers.boardCount', {
              vpn: viaVpn,
              direct: viaDirect,
            })}
          </span>
          <span className="o-srv__key" aria-hidden="true">
            <span>
              <i className="is-vpn" />
              {t('origami.servers.keyVpn')}
            </span>
            <span>
              <i className="is-direct" />
              {t('origami.servers.keyDirect')}
            </span>
          </span>
        </div>

        <nav
          className="o-srv__board"
          aria-label={t('origami.servers.services')}
        >
          {services.map((item, index) => {
            const name = item.group.name
            const route = routes[index]
            const isOpen = open?.name === name
            return (
              <button
                key={name}
                ref={(node) => {
                  if (node) cardsRef.current.set(name, node)
                  else cardsRef.current.delete(name)
                }}
                type="button"
                className={`o-card${route.kind === 'direct' ? ' is-direct' : ''}${
                  isOpen ? ' is-open' : ''
                }`}
                aria-haspopup="dialog"
                aria-expanded={isOpen}
                onClick={(event) =>
                  setOpen({ name, anchor: event.currentTarget })
                }
              >
                <span className="o-card__top">
                  <ServiceIcon groupName={name} />
                  <b>{serviceTitle(name).title}</b>
                </span>
                <span className="o-card__route">
                  {route.kind === 'rules' && (
                    <span className="o-card__quiet">
                      {ownRoutes
                        ? t('origami.routes.count', { count: ownRoutes })
                        : t('origami.routes.none')}
                    </span>
                  )}
                  {route.kind === 'direct' && (
                    <span className="o-card__quiet">
                      {t('origami.servers.direct')}
                    </span>
                  )}
                  {(route.kind === 'auto' || route.kind === 'picked') && (
                    <>
                      <span
                        className={`o-card__tag${route.kind === 'picked' ? ' is-picked' : ''}`}
                      >
                        {t(
                          route.kind === 'auto'
                            ? 'origami.servers.tagAuto'
                            : 'origami.servers.tagPicked',
                        )}
                      </span>
                      <span className="o-card__name">{route.label}</span>
                      <span className="o-card__ping">
                        <Ping
                          delay={route.delay}
                          checking={checking}
                          name={route.name}
                        />
                      </span>
                    </>
                  )}
                </span>
              </button>
            )
          })}
        </nav>

        <p className="o-srv__foot">
          {t('origami.servers.foot')}{' '}
          <button
            type="button"
            className="o-srv__link"
            onClick={() => setReportOpen(true)}
          >
            {t('origami.servers.report')}
          </button>{' '}
          {t('origami.servers.or')}{' '}
          <button
            type="button"
            className="o-srv__link"
            onClick={() =>
              void openSupportChat(current?.support ?? ORIGAMI_LINKS.support)
            }
          >
            {t('origami.servers.support')}
          </button>
        </p>
      </div>
      {service && open && (
        <ServicePicker
          anchor={open.anchor}
          narrow={narrow}
          onClose={() => setOpen(null)}
          service={service}
          autoNode={autoNodeOf(service)}
          autoDelay={autoDelayOf(service)}
          checking={checking}
          pinned={pinned}
          ping={(delay, name) => (
            <Ping delay={delay} checking={checking} name={name} />
          )}
          onChoose={(name, label) => void choose(service, name, label)}
        />
      )}
      <ReportDialog open={reportOpen} onClose={() => setReportOpen(false)} />
    </BasePage>
  )
}
