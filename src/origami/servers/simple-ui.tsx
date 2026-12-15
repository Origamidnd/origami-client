import { useEffect, useRef, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'

import type { ProxyNodeView } from '@/types/proxy-view'

import { Gl, Ic } from '../ui/icons'
import { Ping } from '../ui/ping'

import { countryLabel } from './country'
import { fastestVariant, serviceTitle, type CountryOption } from './model'
import { nodeDelay } from './route'
import { serviceIcon } from './service-icons'
import type { Service } from './services'
import {
  isSilent,
  simpleCountries,
  trafficFlow,
  type SimpleSplit,
} from './simple'
import { autoCountry, countryName } from './simple-hooks'

interface CountryListProps {
  leader: Service
  autoNode?: ProxyNodeView
  /** '' is Auto. */
  chosen: string
  checking: boolean
  /** Two columns, for the Servers tab. */
  wide?: boolean
  onChoose: (country: string) => void
}

/** Auto first, then the countries: the main ones and the rest. Silent countries hide. */
export const CountryList = ({
  leader,
  autoNode,
  chosen,
  checking,
  wide = false,
  onChoose,
}: CountryListProps) => {
  const { t } = useTranslation()
  const countries = simpleCountries(leader)
  const shown = countries.filter(
    (country) => checking || country.base === chosen || !isSilent(country),
  )
  const autoNow = autoCountry(autoNode)
  const autoDelay = nodeDelay(autoNode)

  const row = (country: CountryOption) => {
    const best = fastestVariant(country)
    const picked = country.base === chosen
    const { code, name } = countryLabel(country.base)
    return (
      <button
        key={country.base}
        type="button"
        role="radio"
        aria-checked={picked}
        className={`a3-country${!checking && isSilent(country) ? ' is-off' : ''}`}
        onClick={() => {
          if (!picked) onChoose(country.base)
        }}
      >
        <span>{code && <span className="a3-cc">{code}</span>}</span>
        <span className="a3-country__nm">{name}</span>
        <span>{picked && <Gl name="check" />}</span>
        <Ping delay={best.delay} checking={checking} />
      </button>
    )
  }

  const block = (key: 'main' | 'rest', list: CountryOption[]): ReactNode =>
    list.length > 0 && (
      <div
        className={`a3-blk${wide ? ' is-cols' : ''}`}
        role="radiogroup"
        aria-label={t(`origami.simple.blocks.${key}`)}
      >
        <div className="a3-blk__l">{t(`origami.simple.blocks.${key}`)}</div>
        <div className="a3-meta a3-blk__h">
          {t(`origami.simple.blocks.${key}Hint`)}
        </div>
        <div className="a3-blk__rows">{list.map(row)}</div>
      </div>
    )

  return (
    <>
      <div className="a3-modes is-one">
        <button
          type="button"
          className="a3-mode"
          aria-pressed={chosen === ''}
          onClick={() => {
            if (chosen !== '') onChoose('')
          }}
        >
          <b>
            {chosen === '' && <Gl name="check" />}
            {t('origami.simple.autoTitle')}
          </b>
          <span>
            {autoNow
              ? t('origami.simple.autoNow', {
                  server: autoNow,
                  ping:
                    typeof autoDelay === 'number' && autoDelay > 0
                      ? `, ${t('origami.ping.ms', { ms: autoDelay })}`
                      : '',
                })
              : t('origami.simple.autoHint')}
          </span>
        </button>
      </div>
      <div className="a3-pk__sec">
        <span>{t('origami.simple.orOwn')}</span>
        <span className="a3-meta">{t('origami.simple.legend')}</span>
      </div>
      {block(
        'main',
        shown.filter((country) => country.category === 'main'),
      )}
      {block(
        'rest',
        shown.filter((country) => country.category !== 'main'),
      )}
    </>
  )
}

const FOCUSABLE =
  'button:not(:disabled), [href], input, select, [tabindex]:not([tabindex="-1"])'

/**
 * The country picker on Home, over the screen. It is a modal window for the keyboard too: focus
 * goes in, Tab stays inside, Escape closes it, and focus returns to "Сменить страну".
 */
export const CountrySheet = ({
  onClose,
  ...props
}: Omit<CountryListProps, 'wide'> & { onClose: () => void }) => {
  const { t } = useTranslation()
  const sheetRef = useRef<HTMLElement>(null)
  const headingRef = useRef<HTMLHeadingElement>(null)
  useEffect(() => {
    const opener =
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null
    headingRef.current?.focus({ preventScroll: true })
    return () => {
      if (opener?.isConnected) opener.focus({ preventScroll: true })
    }
  }, [])

  const keepFocusInside = (event: React.KeyboardEvent) => {
    const sheet = sheetRef.current
    if (event.key !== 'Tab' || !sheet) return
    const items = [...sheet.querySelectorAll<HTMLElement>(FOCUSABLE)]
    const first = items[0]
    const last = items[items.length - 1]
    if (!first || !last) return
    const active = document.activeElement
    if (event.shiftKey && (active === first || active === headingRef.current)) {
      event.preventDefault()
      last.focus()
    } else if (!event.shiftKey && active === last) {
      event.preventDefault()
      first.focus()
    }
  }

  return (
    <>
      <button
        type="button"
        className="a3-scrim is-always"
        tabIndex={-1}
        aria-label={t('origami.servers.close')}
        onClick={onClose}
      />
      <aside
        ref={sheetRef}
        className="a3-picker a3-picker--float"
        role="dialog"
        aria-modal="true"
        aria-labelledby="a3-simple-title"
        onKeyDown={(event) => {
          if (event.key === 'Escape') {
            event.stopPropagation()
            onClose()
            return
          }
          keepFocusInside(event)
        }}
      >
        <div className="a3-pk__head">
          <div className="a3-pk__t">
            <h2 id="a3-simple-title" ref={headingRef} tabIndex={-1}>
              {t('origami.simple.title')}
            </h2>
            <p className="a3-meta">{t('origami.simple.sheetHint')}</p>
          </div>
          <button
            type="button"
            className="a3-iconbtn"
            aria-label={t('origami.servers.close')}
            title={t('origami.servers.close')}
            onClick={onClose}
          >
            <Ic name="x" />
          </button>
        </div>
        <hr className="a3-crease" />
        <div className="a3-pk__body">
          <CountryList {...props} />
        </div>
      </aside>
    </>
  )
}

/** Servers tab in simple mode: the countries on the left, how the traffic goes on the right. */
export const SimpleBoard = ({
  split,
  autoNode,
  chosen,
  checking,
  onChoose,
  onByGroups,
}: {
  split: SimpleSplit
  autoNode?: ProxyNodeView
  chosen: string
  checking: boolean
  onChoose: (country: string) => void
  onByGroups: () => void
}) => {
  const { t } = useTranslation()
  const leader = split.vpn[0]
  if (!leader) return null
  const flow = trafficFlow(split)
  const autoNow = autoCountry(autoNode)
  const viaNow = chosen
    ? countryName(chosen)
    : autoNow
      ? t('origami.simple.autoVia', { server: autoNow })
      : t('origami.simple.autoShort')

  const list = (services: Service[]) =>
    services.map((service) => (
      <li key={service.group.name}>
        <Ic name={serviceIcon(service.group.name)} />
        <span>{serviceTitle(service.group.name).title}</span>
      </li>
    ))

  return (
    <div className="a3-simple">
      <div
        className="a3-frame a3-simple__pick"
        role="group"
        aria-label={t('origami.simple.title')}
      >
        <CountryList
          leader={leader}
          autoNode={autoNode}
          chosen={chosen}
          checking={checking}
          wide
          onChoose={onChoose}
        />
      </div>
      <section
        className="a3-frame a3-simple__flow"
        aria-labelledby="a3-simple-flow"
      >
        <h2 id="a3-simple-flow" className="a3-meta">
          {t('origami.simple.flow')}
        </h2>
        {/* The only exception goes first: the list through the VPN is long. */}
        {flow.direct.length > 0 && (
          <>
            <div className="a3-simple__sec">
              <b>{t('origami.simple.direct')}</b>
              <span className="a3-meta">{t('origami.simple.noVpn')}</span>
            </div>
            <ul>{list(flow.direct)}</ul>
          </>
        )}
        <div className="a3-simple__sec">
          <b>{t('origami.simple.viaVpn')}</b>
          <span className="a3-meta">{viaNow}</span>
        </div>
        <ul>{list(flow.vpn)}</ul>
        <button type="button" className="a3-btn" onClick={onByGroups}>
          <Ic name="sliders" />
          {t('origami.simple.byGroups')}
        </button>
        <p className="a3-meta">{t('origami.simple.byGroupsHint')}</p>
      </section>
    </div>
  )
}
