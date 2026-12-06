import {
  Button,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
} from '@mui/material'
import { useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { useProxiesData } from '@/providers/app-data-context'
import { showNotice } from '@/services/notice-service'

import { countryLabel } from '../servers/country'
import { serviceTitle } from '../servers/model'
import {
  initialSimple,
  simpleCountries,
  splitServices,
  vpnAgree,
  vpnRows,
} from '../servers/simple'
import { useSimpleMode } from '../simple-mode'
import { Gl } from '../ui/icons'

const Country = ({ base }: { base: string }) => {
  const { code, name } = countryLabel(base)
  return (
    <>
      {code && <span className="a3-cc">{code}</span>}
      {name}
    </>
  )
}

interface ModeChoiceProps {
  /** One card under the other, for a narrow place such as the server frame on Home. */
  stacked?: boolean
  /** The line that says where to change it later: on the first launch and on Home. */
  note?: boolean
  /** Called once the choice is made, the reset question included. */
  onDone?: () => void
}

/**
 * How to pick a server: one country for everything through the VPN (simple mode), or a country for
 * each service. Choosing one country over services that go different ways asks first, with the
 * country to reset them to.
 */
export const ModeChoice = ({
  stacked = false,
  note = false,
  onDone,
}: ModeChoiceProps) => {
  const { t } = useTranslation()
  const { proxyView } = useProxiesData()
  const simple = useSimpleMode()
  const [asking, setAsking] = useState(false)
  const [country, setCountry] = useState('')
  const split = useMemo(
    () => (proxyView ? splitServices(proxyView) : null),
    [proxyView],
  )

  const save = (enabled: boolean, chosen?: string) => {
    onDone?.()
    void simple
      .setEnabled(enabled, chosen)
      .catch((error) => showNotice.error(error))
  }

  const choose = (one: boolean) => {
    if (one === simple.enabled) return onDone?.()
    if (!one || !split || split.vpn.length === 0) return save(one)
    if (vpnAgree(split)) {
      return save(true, initialSimple(proxyView!, split)?.country ?? '')
    }
    setCountry('')
    setAsking(true)
  }

  const rows = split ? vpnRows(split) : []
  const own = rows.filter((row) => row.country !== '')
  const anyAuto = rows.some((row) => row.country === '')
  const countries = split?.vpn[0] ? simpleCountries(split.vpn[0]) : []

  const card = (one: boolean) => {
    const picked = simple.enabled === one
    const key = one ? 'one' : 'groups'
    return (
      <button
        type="button"
        role="radio"
        aria-checked={picked}
        className="a3-mode"
        onClick={() => choose(one)}
      >
        <b>
          {picked && <Gl name="check" />}
          {t(`origami.simple.choice.${key}Title`)}
        </b>
        {one && (
          <span className="a3-mode__tag">
            {t('origami.simple.choice.oneTag')}
          </span>
        )}
        <span>{t(`origami.simple.choice.${key}Text`)}</span>
      </button>
    )
  }

  return (
    <>
      <div
        className={`a3-modes a3-modechoice${stacked ? ' is-one' : ''}`}
        role="radiogroup"
        aria-label={t('origami.simple.choice.section')}
      >
        {card(true)}
        {card(false)}
      </div>
      {note && (
        <p className="a3-meta a3-modechoice__note">
          {t('origami.simple.choice.note')}
        </p>
      )}
      <Dialog open={asking} onClose={() => setAsking(false)} maxWidth="xs">
        <DialogTitle>{t('origami.simple.reset.title')}</DialogTitle>
        <DialogContent>
          <p>{t('origami.simple.reset.lead')}</p>
          <div className="a3-resetlist">
            {own.map((row) => (
              <div key={row.service.group.name} className="a3-kv">
                <span>{serviceTitle(row.service.group.name).title}</span>
                <span>
                  <Country base={row.country} />
                </span>
              </div>
            ))}
            {anyAuto && (
              <div className="a3-kv">
                <span>{t('origami.simple.reset.rest')}</span>
                <span className="a3-muted">
                  {t('origami.simple.autoShort')}
                </span>
              </div>
            )}
          </div>
          <p>{t('origami.simple.reset.body')}</p>
          <label className="a3-resetpick">
            <span className="a3-meta">{t('origami.simple.reset.country')}</span>
            <select
              value={country}
              onChange={(event) => setCountry(event.target.value)}
            >
              <option value="">{t('origami.simple.autoTitle')}</option>
              {countries.map((item) => (
                <option key={item.base} value={item.base}>
                  {countryLabel(item.base).name}
                </option>
              ))}
            </select>
          </label>
        </DialogContent>
        <DialogActions>
          <Button
            onClick={() => {
              setAsking(false)
              onDone?.()
            }}
          >
            {t('origami.simple.reset.keep')}
          </Button>
          <Button
            variant="contained"
            onClick={() => {
              setAsking(false)
              save(true, country)
            }}
          >
            {t('origami.simple.reset.apply')}
          </Button>
        </DialogActions>
      </Dialog>
    </>
  )
}
