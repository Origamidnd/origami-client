import { useEffect, useRef, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'

import type { ProxyNodeView } from '@/types/proxy-view'

import { OwnRoutes } from '../routes/own-routes'
import { OWN_GROUP } from '../routes/routes'
import { Gl, Ic } from '../ui/icons'

import { isVariantPinned, setVariantPinned } from './auto-variant'
import { countryLabel } from './country'
import {
  countryAnswers,
  fastestVariant,
  groupCountries,
  parseServerName,
  PLAIN_VARIANT,
  serviceTitle,
  type CountryOption,
  type ServerCategory,
} from './model'
import { serverOptions, type Service } from './services'

const BLOCK_ORDER: ServerCategory[] = ['main', 'extra', 'other']
const GAMES_ORDER: ServerCategory[] = ['other', 'main', 'extra']

export type PingRender = (
  delay: number | null | undefined,
  name?: string,
) => ReactNode

interface PickerProps {
  service: Service
  /** The node the service's Auto group points at now. */
  autoNode?: ProxyNodeView
  checking: boolean
  pinned: ReadonlySet<string>
  ping: PingRender
  onChoose: (name: string, label: string) => void
}

const Country = ({ base }: { base: string }) => {
  const { code, name } = countryLabel(base)
  return (
    <>
      <span>{code && <span className="a3-cc">{code}</span>}</span>
      <span className="a3-country__nm">{name}</span>
    </>
  )
}

/** What one service can go through: Auto, Direct or a country, with warnings for risky picks. */
const PickerBody = ({
  service,
  autoNode,
  checking,
  pinned,
  ping,
  onChoose,
  bodyRef,
}: PickerProps & { bodyRef: React.Ref<HTMLDivElement> }) => {
  const { t } = useTranslation()
  const title = serviceTitle(service.group.name)
  const isGames = /игр/i.test(title.title)
  const isOwn = service.group.name === OWN_GROUP
  const countries = groupCountries(serverOptions(service))
  const now = service.group.now
  const viaDirect = !!service.direct && now === service.direct.name
  const viaAuto = !!service.auto && now === service.auto.name

  // Picks that quietly break the service get a line of their own.
  const warning = viaDirect
    ? title.warnDirect
    : now && service.direct
      ? title.warnAbroad
      : undefined
  const tip = title.prefersDirect
    ? t('origami.servers.tipDirect')
    : service.auto
      ? t('origami.servers.tipAuto')
      : null

  const modes = (
    <div
      className={`a3-modes${service.direct && service.auto ? '' : ' is-one'}`}
    >
      {service.auto && (
        <button
          type="button"
          className="a3-mode"
          aria-pressed={viaAuto}
          onClick={() =>
            service.auto &&
            onChoose(service.auto.name, t('origami.servers.auto'))
          }
        >
          <b>
            {viaAuto && <Gl name="check" />}
            {t('origami.servers.autoTitle')}
          </b>
          <span>
            {autoNode
              ? t('origami.servers.autoNowShort', {
                  server: countryLabel(
                    parseServerName(autoNode.name, autoNode.type).base,
                  ).name,
                })
              : t('origami.servers.autoHint')}
          </span>
        </button>
      )}
      {service.direct && (
        <button
          type="button"
          className="a3-mode"
          aria-pressed={viaDirect}
          onClick={() =>
            service.direct &&
            onChoose(service.direct.name, t('origami.servers.direct'))
          }
        >
          <b>
            {viaDirect && <Gl name="check" />}
            {t('origami.servers.direct')}
          </b>
          <span>{t('origami.servers.directShort')}</span>
        </button>
      )}
    </div>
  )

  const advice = (
    <>
      {tip && <p className="a3-meta a3-pk__tip">{tip}</p>}
      {warning && (
        <div className="a3-hintband a3-pk__warn" role="status">
          <Gl name="bang" />
          <span>{warning}</span>
        </div>
      )}
    </>
  )

  const renderCountry = (country: CountryOption): ReactNode => {
    const chosen = country.variants.find((option) => option.name === now)
    const best = fastestVariant(country)
    const shown = chosen ?? best
    const many = country.variants.length > 1
    const label = (variant: string) =>
      variant === PLAIN_VARIANT ? country.base : `${country.base}, ${variant}`
    const silent = !checking && !countryAnswers(country)
    const byHand = isVariantPinned(pinned, service.group.name, country.base)
    return (
      <div key={`${country.category}:${country.base}`}>
        <button
          type="button"
          role="radio"
          aria-checked={!!chosen}
          className={`a3-country${silent ? ' is-off' : ''}`}
          onClick={() => {
            if (!chosen) onChoose(best.name, label(best.variant))
          }}
        >
          <Country base={country.base} />
          <span>{chosen && <Gl name="check" />}</span>
          {ping(shown.delay, shown.name)}
        </button>
        {chosen && many && (
          <div
            className="a3-variants"
            role="group"
            aria-label={t('origami.servers.variant')}
            title={t('origami.servers.variantHelp')}
          >
            {country.variants.map((option) => (
              <button
                key={option.name}
                type="button"
                className="a3-chip"
                aria-pressed={option.name === now}
                onClick={() => {
                  // A variant picked by hand stays; automatic switching skips it in this service.
                  setVariantPinned(service.group.name, country.base, true)
                  onChoose(option.name, label(option.variant))
                }}
              >
                {option.variant}
                <span className="a3-muted">·</span>
                {ping(option.delay, option.name)}
              </button>
            ))}
            <button
              type="button"
              role="checkbox"
              className="a3-vchk"
              aria-checked={!byHand}
              onClick={() => {
                setVariantPinned(service.group.name, country.base, !byHand)
                if (byHand && best.name !== now) {
                  onChoose(best.name, label(best.variant))
                }
              }}
            >
              <span className="a3-vchk__box" aria-hidden="true">
                <Gl name="check" />
              </span>
              {t('origami.servers.autoVariant')}
            </button>
          </div>
        )}
      </div>
    )
  }

  const blocks = (isGames ? GAMES_ORDER : BLOCK_ORDER).map((category) => {
    const block = countries.filter((country) => country.category === category)
    if (block.length === 0) return null
    const key =
      category === 'other' && isGames
        ? ('origami.servers.blocks.games' as const)
        : (`origami.servers.blocks.${category}` as const)
    return (
      <div
        key={category}
        className="a3-blk"
        role="radiogroup"
        aria-label={t(key)}
      >
        <div className="a3-blk__l">{t(key)}</div>
        <div className="a3-meta a3-blk__h">{t(`${key}Hint` as const)}</div>
        {block.map(renderCountry)}
      </div>
    )
  })

  return (
    <div className={`a3-pk__body${isOwn ? ' is-own' : ''}`} ref={bodyRef}>
      {isOwn && (
        <>
          <OwnRoutes />
          <hr className="a3-crease a3-pk__sep" />
          <div className="a3-pk__sec">
            <span>{t('origami.routes.server')}</span>
          </div>
          <p className="a3-meta">{t('origami.routes.serverHint')}</p>
        </>
      )}
      {modes}
      {advice}
      {countries.length > 0 && (
        <div className="a3-pk__sec">
          <span>{t('origami.servers.ownCountry')}</span>
          <span className="a3-meta">{t('origami.servers.legendShort')}</span>
        </div>
      )}
      {blocks}
    </div>
  )
}

/**
 * The picker opens next to the list, so the services stay in sight; a narrow window gets it as a
 * sheet from the bottom. Keyboard focus moves into it and back to the row when it closes.
 */
export const ServicePicker = ({
  onClose,
  nowLine,
  ...props
}: PickerProps & {
  onClose: () => void
  /** "Сейчас: ..." under the title. */
  nowLine: ReactNode
}) => {
  const { t } = useTranslation()
  const headingRef = useRef<HTMLHeadingElement>(null)
  const name = props.service.group.name
  const title = serviceTitle(name)
  const isOwn = name === OWN_GROUP

  const bodyRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    headingRef.current?.focus({ preventScroll: true })
    // Show the picked country with its variants, from the top of its block when that fits.
    const body = bodyRef.current
    const chosen = body?.querySelector<HTMLElement>(
      '.a3-country[aria-checked="true"]',
    )
    if (!body || !chosen) return
    const variants = chosen.nextElementSibling as HTMLElement | null
    const last = variants?.classList.contains('a3-variants') ? variants : chosen
    const top = (element: HTMLElement) =>
      element.getBoundingClientRect().top -
      body.getBoundingClientRect().top +
      body.scrollTop
    const bottom = top(last) + last.offsetHeight + 12
    if (bottom <= body.clientHeight) return
    const block = chosen.closest<HTMLElement>('.a3-blk')
    const blockTop = block ? top(block) - 10 : bottom - body.clientHeight
    body.scrollTop =
      bottom - blockTop <= body.clientHeight
        ? blockTop
        : bottom - body.clientHeight
  }, [name])

  return (
    <aside
      className={`a3-picker${isOwn ? ' is-own' : ''}`}
      aria-labelledby="a3-pk-title"
      onKeyDown={(event) => {
        if (event.key === 'Escape') {
          event.stopPropagation()
          onClose()
        }
      }}
    >
      <div className="a3-pk__head">
        <div className="a3-pk__t">
          <h2 id="a3-pk-title" ref={headingRef} tabIndex={-1}>
            {title.title}
          </h2>
          {title.hint && <p className="a3-meta">{title.hint}</p>}
          {!isOwn && <div className="a3-pk__now">{nowLine}</div>}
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
      <PickerBody {...props} bodyRef={bodyRef} />
    </aside>
  )
}
