import { useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { useTrafficData } from '@/hooks/use-traffic-data'
import { useVerge } from '@/hooks/use-verge'
import { useVisibility } from '@/hooks/use-visibility'
import { useProxiesData } from '@/providers/app-data-context'
import { showNotice } from '@/services/notice-service'

import { formatSpeed } from '../format-bytes'
import { hasOtherWay } from '../servers/auto-variant'
import { countryLabel } from '../servers/country'
import { parseServerName, serviceTitle } from '../servers/model'
import {
  autoNodeOf,
  hasCountryChoice,
  routeOf,
  type ServiceRoute,
} from '../servers/route'
import { buildServices } from '../servers/services'
import {
  countryGone,
  splitServices,
  trafficFlow,
  type SimpleSplit,
} from '../servers/simple'
import {
  countryName,
  titlesLine,
  useCheckUpdates,
  useQuietCheck,
} from '../servers/simple-hooks'
import { CountrySheet } from '../servers/simple-ui'
import { ModeChoice } from '../settings/mode-choice'
import { markModeAsked, useModeAsked, useSimpleMode } from '../simple-mode'
import { Gl, Ic } from '../ui/icons'
import { Ping } from '../ui/ping'

import type { HomeState } from './home-state'
import { useOpenService } from './use-open-servers'

// The group that carries blocked sites is the one the frame is about; others show only when they
// go through a country picked for them.
const MAIN = /заблокир|blocked/i
const OWN_ROWS = 3

const Country = ({ label }: { label: string }) => {
  const { code, name } = countryLabel(label)
  return (
    <>
      {code && <span className="a3-cc">{code}</span>}
      <span className="a3-srv__nm">{name}</span>
    </>
  )
}

const Speed = () => {
  const { t } = useTranslation()
  const visible = useVisibility()
  const {
    response: { data: traffic },
  } = useTrafficData({ enabled: visible })
  return (
    <p className="a3-meta a3-srv__speed">
      {t('origami.home.server.speedDown')}{' '}
      <span className="a3-num a3-ink">{formatSpeed(traffic?.down ?? 0)}</span>
      {' · '}
      {t('origami.home.server.speedUp')}{' '}
      <span className="a3-num a3-ink">{formatSpeed(traffic?.up ?? 0)}</span>
    </p>
  )
}

/** Once, for those who came with an update: how to pick a server, in place of the frame. */
const ModeQuestion = () => {
  const { t } = useTranslation()
  return (
    <section
      className="a3-frame a3-fsec a3-srv"
      aria-labelledby="a3-mode-question"
    >
      <div className="a3-fsec__head">
        <h2 id="a3-mode-question" className="a3-meta">
          {t('origami.simple.choice.question')}
        </h2>
      </div>
      <p className="a3-meta a3-srv__lead">{t('origami.simple.choice.lead')}</p>
      <ModeChoice stacked onDone={markModeAsked} />
    </section>
  )
}

/** Home: in simple mode the one country for the VPN, otherwise the server of blocked sites. */
export const ServerFrame = ({ state }: { state: HomeState }) => {
  const { proxyView } = useProxiesData()
  const simple = useSimpleMode()
  const asked = useModeAsked()
  const split = useMemo(
    () => (proxyView ? splitServices(proxyView) : null),
    [proxyView],
  )
  if (!asked && split?.vpn.length) return <ModeQuestion />
  if (simple.enabled && split?.vpn.length) {
    return <SimpleFrame state={state} split={split} />
  }
  return <GroupsFrame state={state} />
}

const isLive = (state: HomeState) =>
  state === 'on' ||
  state === 'partial' ||
  state === 'expired' ||
  state === 'onlyTelegram'

const livePing = (
  state: HomeState,
  route: ServiceRoute | undefined,
  waiting: string,
  none: string,
) => {
  if (state === 'down' || state === 'conflict') {
    return (
      <span className="a3-srv__p a3-danger">
        <Gl name="cross" />
        {none}
      </span>
    )
  }
  const live = isLive(state)
  if (!live || !route || !('delay' in route)) {
    return (
      <span className="a3-srv__p a3-muted">
        {state === 'connecting' ? waiting : '-'}
      </span>
    )
  }
  return <Ping delay={route.delay} className="a3-srv__p" big />
}

/** Simple mode: the country everything through the VPN goes by, and what goes which way. */
const SimpleFrame = ({
  state,
  split,
}: {
  state: HomeState
  split: SimpleSplit
}) => {
  const { t } = useTranslation()
  const { proxyView } = useProxiesData()
  const { verge } = useVerge()
  const simple = useSimpleMode()
  const [open, setOpen] = useState(false)
  const leader = split.vpn[0]
  const { checking, run, runIfOld } = useQuietCheck(leader)
  useCheckUpdates()
  if (!proxyView || !leader) return null
  const route = routeOf(proxyView, leader)
  const autoNode = autoNodeOf(proxyView, leader)
  const flow = trafficFlow(split, verge?.origami_routes ?? [])
  const gone = countryGone(leader, simple.country)
  // The groups are not on the chosen country yet, or the core did not take the switch.
  const moving =
    !gone &&
    simple.country !== '' &&
    parseServerName(leader.group.now ?? '').base !== simple.country
  const silent =
    simple.country !== '' &&
    !moving &&
    isLive(state) &&
    'delay' in route &&
    route.delay === null
  // Another variant of the country may answer: the background check moves there by itself.
  const rechecking = silent && hasOtherWay(leader)

  return (
    <section
      className="a3-frame a3-fsec a3-srv"
      aria-label={t('origami.simple.title')}
    >
      <div className="a3-fsec__head">
        <h2 className="a3-meta">{t('origami.simple.title')}</h2>
        <button
          type="button"
          className="a3-btn a3-btn--quiet"
          aria-expanded={open}
          onClick={() => {
            setOpen(true)
            runIfOld()
          }}
        >
          {t('origami.simple.change')}
          <Ic name="chev" />
        </button>
      </div>
      <div className="a3-srv__main a3-big">
        {'label' in route ? (
          <Country label={route.label} />
        ) : (
          <span className="a3-srv__nm a3-muted">
            {t('origami.home.server.none')}
          </span>
        )}
        {'label' in route &&
          livePing(
            rechecking ? 'connecting' : state,
            route,
            t('origami.home.server.waiting'),
            t('origami.ping.none'),
          )}
      </div>
      <p
        className={`a3-meta a3-srv__lead${silent && !rechecking ? ' a3-danger' : ''}`}
      >
        {rechecking
          ? t('origami.simple.rechecking')
          : silent
            ? t('origami.simple.silent')
            : gone
              ? t('origami.simple.gone', {
                  country: countryName(simple.country),
                })
              : moving
                ? t('origami.simple.moving', {
                    country: countryName(simple.country),
                  })
                : simple.country === ''
                  ? t('origami.simple.leadAuto')
                  : t('origami.simple.leadPicked')}
      </p>
      <dl className="a3-srv__flow">
        <dt className="a3-muted">{t('origami.simple.viaVpn')}</dt>
        <dd>{titlesLine(flow.vpn)}</dd>
        {flow.direct.length > 0 && (
          <>
            <dt className="a3-muted">{t('origami.simple.direct')}</dt>
            <dd>{titlesLine(flow.direct)}</dd>
          </>
        )}
      </dl>
      <Speed />
      {open && (
        <CountrySheet
          leader={leader}
          autoNode={autoNode}
          chosen={simple.country}
          checking={checking}
          onCheck={() => void run()}
          onClose={() => setOpen(false)}
          onChoose={(country) => {
            // The frame itself shows the new country once the sheet closes.
            setOpen(false)
            void simple.setCountry(country).catch((error) => {
              showNotice.error(error)
            })
          }}
        />
      )}
    </section>
  )
}

/** Home: the server blocked sites go through, its ping, and services with a country of their own. */
const GroupsFrame = ({ state }: { state: HomeState }) => {
  const { t } = useTranslation()
  const { proxyView } = useProxiesData()
  const openService = useOpenService()

  const { main, own } = useMemo(() => {
    if (!proxyView) return { main: null, own: [] }
    const services = buildServices(proxyView)
    const first = services.find((item) => MAIN.test(item.group.name))
    const mainService = first ?? services[0]
    return {
      main: mainService
        ? { service: mainService, route: routeOf(proxyView, mainService) }
        : null,
      own: services
        .filter((item) => item !== mainService && hasCountryChoice(item))
        .map((item) => ({ service: item, route: routeOf(proxyView, item) }))
        .filter(({ route }) => route.kind === 'picked')
        .slice(0, OWN_ROWS),
    }
  }, [proxyView])

  const live = isLive(state)
  const route: ServiceRoute | undefined = main?.route
  const ping = (() => {
    if (state === 'down' || state === 'conflict') {
      return (
        <span className="a3-srv__p a3-danger">
          <Gl name="cross" />
          {t('origami.ping.none')}
        </span>
      )
    }
    if (!live || !route || !('delay' in route)) {
      return (
        <span className="a3-srv__p a3-muted">
          {state === 'connecting' ? t('origami.home.server.waiting') : '-'}
        </span>
      )
    }
    return <Ping delay={route.delay} className="a3-srv__p" big />
  })()

  const lead =
    route?.kind === 'auto'
      ? t('origami.home.server.leadAuto')
      : route?.kind === 'picked'
        ? t('origami.home.server.leadPicked')
        : route?.kind === 'direct'
          ? t('origami.home.server.leadDirect')
          : null

  return (
    <section
      className="a3-frame a3-fsec a3-srv"
      aria-label={t('origami.home.server.title')}
    >
      <div className="a3-fsec__head">
        <h2 className="a3-meta">{t('origami.home.server.title')}</h2>
        {main && (
          <button
            type="button"
            className="a3-btn a3-btn--quiet"
            onClick={() => openService(main.service.group.name)}
          >
            {t('origami.home.server.change')}
            <Ic name="chev" />
          </button>
        )}
      </div>
      <div className="a3-srv__main a3-big">
        {route && 'label' in route ? (
          <Country label={route.label} />
        ) : route?.kind === 'direct' ? (
          <span className="a3-srv__nm">{t('origami.servers.direct')}</span>
        ) : (
          <span className="a3-srv__nm a3-muted">
            {t('origami.home.server.none')}
          </span>
        )}
        {route && 'label' in route && ping}
      </div>
      {lead && <p className="a3-meta a3-srv__lead">{lead}</p>}
      {own.length > 0 && (
        <div className="a3-srv__rows" aria-label={t('origami.home.server.own')}>
          {own.map(({ service, route: item }) => (
            <div key={service.group.name} className="a3-frow">
              <span className="a3-frow__svc">
                {serviceTitle(service.group.name).title}
              </span>
              <span className="a3-frow__v">
                {'label' in item && <Country label={item.label} />}
              </span>
              {live && 'delay' in item ? (
                <Ping delay={item.delay} className="a3-frow__p" />
              ) : (
                <span className="a3-frow__p a3-muted">-</span>
              )}
            </div>
          ))}
        </div>
      )}
      <Speed />
    </section>
  )
}
