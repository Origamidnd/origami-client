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

const Country = ({ base }: { base: string }) => {
  const { code, name } = countryLabel(base)
  return (
    <>
      {code && <span className="a3-cc">{code}</span>}
      {name}
    </>
  )
}

/**
 * The simple mode switch for Settings. Turning it on over services that go different ways asks
 * first, with the country to reset them to.
 */
export const SimpleModeSwitch = ({
  toggle,
}: {
  toggle: (
    checked: boolean,
    onChange: (value: boolean) => void,
  ) => React.ReactNode
}) => {
  const { t } = useTranslation()
  const { proxyView } = useProxiesData()
  const simple = useSimpleMode()
  const [asking, setAsking] = useState(false)
  const [country, setCountry] = useState('')
  const split = useMemo(
    () => (proxyView ? splitServices(proxyView) : null),
    [proxyView],
  )

  const save = (enabled: boolean, chosen?: string) =>
    void simple
      .setEnabled(enabled, chosen)
      .catch((error) => showNotice.error(error))

  const change = (value: boolean) => {
    if (!value || !split || split.vpn.length === 0) return save(value)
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

  return (
    <>
      {toggle(simple.enabled, change)}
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
          <Button onClick={() => setAsking(false)}>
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
