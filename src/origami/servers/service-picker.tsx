import { CloseRounded, HelpOutlineRounded } from '@mui/icons-material'
import { Drawer, IconButton, Popover, Tooltip } from '@mui/material'
import type { ReactNode } from 'react'
import { useTranslation } from 'react-i18next'

import type { ProxyNodeView } from '@/types/proxy-view'

import { OwnRoutes } from '../routes/own-routes'
import { OWN_GROUP } from '../routes/routes'

import { setVariantPinned } from './auto-variant'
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
import { GlyphTile, ServiceIcon } from './service-icon'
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
  autoDelay: number | null | undefined
  checking: boolean
  pinned: ReadonlySet<string>
  ping: PingRender
  onChoose: (name: string, label: string) => void
}

/** What one service can go through: Auto, Direct or a country, with warnings for risky picks. */
const PickerBody = ({
  service,
  autoNode,
  autoDelay,
  checking,
  pinned,
  ping,
  onChoose,
}: PickerProps) => {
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
    <div className={`o-pick__modes${service.direct ? '' : ' is-one'}`}>
      {service.auto && (
        <button
          type="button"
          className={`o-pick__mode${viaAuto ? ' is-on' : ''}`}
          aria-pressed={viaAuto}
          onClick={() =>
            service.auto &&
            onChoose(service.auto.name, t('origami.servers.auto'))
          }
        >
          <GlyphTile glyph="auto" small />
          <span className="o-pick__mode-text">
            <b>{t('origami.servers.autoTitle')}</b>
            <small>
              {autoNode
                ? t('origami.servers.autoNowShort', {
                    server: parseServerName(autoNode.name, autoNode.type).base,
                  })
                : t('origami.servers.autoHint')}
            </small>
          </span>
          {ping(autoDelay, autoNode?.name)}
        </button>
      )}
      {service.direct && (
        <button
          type="button"
          className={`o-pick__mode${viaDirect ? ' is-on' : ''}`}
          aria-pressed={viaDirect}
          onClick={() =>
            service.direct &&
            onChoose(service.direct.name, t('origami.servers.direct'))
          }
        >
          <GlyphTile glyph="direct" small />
          <span className="o-pick__mode-text">
            <b>{t('origami.servers.direct')}</b>
            <small>{t('origami.servers.directShort')}</small>
          </span>
        </button>
      )}
    </div>
  )

  const renderCountry = (country: CountryOption): ReactNode => {
    const chosen = country.variants.find((option) => option.name === now)
    const best = fastestVariant(country)
    const shown = chosen ?? best
    const many = country.variants.length > 1
    const label = (variant: string) =>
      variant === PLAIN_VARIANT ? country.base : `${country.base}, ${variant}`
    return (
      <div
        key={`${country.category}:${country.base}`}
        className={`o-srv__country${chosen ? ' is-on' : ''}${
          !checking && !countryAnswers(country) ? ' is-off' : ''
        }`}
      >
        <button
          type="button"
          className="o-srv__country-btn"
          aria-pressed={!!chosen}
          onClick={() => {
            if (!chosen) onChoose(best.name, label(best.variant))
          }}
        >
          <span className="o-srv__country-name">{country.base}</span>
          {chosen && many && <span className="o-hint">{chosen.variant}</span>}
          {ping(shown.delay, shown.name)}
        </button>
        {chosen && many && (
          <div className="o-srv__variants">
            <div className="o-srv__variants-title">
              {t('origami.servers.variant')}
              <Tooltip
                arrow
                placement="top-start"
                enterDelay={80}
                enterTouchDelay={0}
                leaveTouchDelay={5000}
                disableInteractive
                title={t('origami.servers.variantHelp')}
                slotProps={{ tooltip: { className: 'o-tip' } }}
              >
                <button
                  type="button"
                  className="o-srv__q"
                  aria-label={t('origami.servers.variantHelpLabel')}
                >
                  <HelpOutlineRounded />
                </button>
              </Tooltip>
            </div>
            <div className="o-srv__chips">
              {country.variants.map((option) => (
                <button
                  key={option.name}
                  type="button"
                  className={`o-srv__chip${option.name === now ? ' is-on' : ''}`}
                  aria-pressed={option.name === now}
                  onClick={() => {
                    // A variant picked by hand stays; automatic switching skips this country.
                    setVariantPinned(country.base, true)
                    onChoose(option.name, label(option.variant))
                  }}
                >
                  {option.variant}
                  {ping(option.delay, option.name)}
                </button>
              ))}
            </div>
            <label className="o-srv__auto">
              <input
                type="checkbox"
                checked={!pinned.has(country.base)}
                onChange={(event) => {
                  const auto = event.target.checked
                  setVariantPinned(country.base, !auto)
                  if (auto && best.name !== now) {
                    onChoose(best.name, label(best.variant))
                  }
                }}
              />
              {t('origami.servers.autoVariant')}
            </label>
          </div>
        )}
      </div>
    )
  }

  const blocks = (isGames ? GAMES_ORDER : BLOCK_ORDER).map((category) => {
    const block = countries.filter((country) => country.category === category)
    if (block.length === 0) return null
    return (
      <div key={category}>
        <div className="o-srv__label">
          {t(
            category === 'other' && isGames
              ? 'origami.servers.blocks.games'
              : `origami.servers.blocks.${category}`,
          )}
        </div>
        <p className="o-srv__block-hint">
          {t(
            category === 'other' && isGames
              ? 'origami.servers.blocks.gamesHint'
              : `origami.servers.blocks.${category}Hint`,
          )}
        </p>
        {block.map(renderCountry)}
      </div>
    )
  })

  const advice = (
    <>
      {warning && (
        <p className="o-pick__warn" role="status">
          {warning}
        </p>
      )}
      {tip && <p className="o-pick__tip">{tip}</p>}
    </>
  )

  return (
    <>
      <div className="o-pick__head">
        <div className="o-pick__title">
          <ServiceIcon groupName={service.group.name} small />
          <h3 id="o-pick-title">{title.title}</h3>
        </div>
        {title.hint && <p className="o-pick__hint">{title.hint}</p>}
        {!isOwn && (
          <>
            {modes}
            {advice}
          </>
        )}
      </div>
      <div className="o-pick__body">
        {isOwn && (
          <>
            <OwnRoutes />
            <div className="o-srv__label">
              {t('origami.routes.server').toUpperCase()}
            </div>
            <p className="o-srv__block-hint">
              {t('origami.routes.serverHint')}
            </p>
            <div className="o-pick__own-modes">{modes}</div>
            {advice}
          </>
        )}
        {countries.length > 0 && (
          <div className="o-pick__own-country">
            <span>{t('origami.servers.ownCountry')}</span>
            <span className="o-hint">{t('origami.servers.legendShort')}</span>
          </div>
        )}
        {blocks}
      </div>
    </>
  )
}

/**
 * The picker opens next to the card it belongs to, so the board stays in sight; a narrow window
 * gets it as a sheet from the bottom.
 */
export const ServicePicker = ({
  anchor,
  narrow,
  onClose,
  ...props
}: PickerProps & {
  anchor: HTMLElement | null
  narrow: boolean
  onClose: () => void
}) => {
  const { t } = useTranslation()
  const wide = props.service.group.name === OWN_GROUP
  const content = (
    <>
      <IconButton
        size="small"
        className="o-pick__close"
        aria-label={t('origami.servers.close')}
        onClick={onClose}
      >
        <CloseRounded fontSize="small" />
      </IconButton>
      <PickerBody {...props} />
    </>
  )

  if (narrow) {
    return (
      <Drawer
        anchor="bottom"
        open={!!anchor}
        onClose={onClose}
        slotProps={{
          paper: {
            className: 'o-pick o-pick--sheet',
            role: 'dialog',
            'aria-labelledby': 'o-pick-title',
          },
        }}
      >
        {content}
      </Drawer>
    )
  }

  // Open to the right of the card when it fits, otherwise to its left.
  const rect = anchor?.getBoundingClientRect()
  const width = wide ? 480 : 384
  const right = !rect || rect.right + width + 16 < window.innerWidth
  return (
    <Popover
      open={!!anchor}
      anchorEl={anchor}
      onClose={onClose}
      anchorOrigin={{ vertical: 'top', horizontal: right ? 'right' : 'left' }}
      transformOrigin={{
        vertical: 'top',
        horizontal: right ? 'left' : 'right',
      }}
      slotProps={{
        paper: {
          className: `o-pick${wide ? ' o-pick--wide' : ''}${right ? ' is-right' : ' is-left'}`,
          role: 'dialog',
          'aria-labelledby': 'o-pick-title',
        },
      }}
    >
      {content}
    </Popover>
  )
}
