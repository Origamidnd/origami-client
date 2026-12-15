import {
  Button,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
} from '@mui/material'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'

import { countryLabel } from '../servers/country'
import { serviceTitle } from '../servers/model'

import type { ModeQuestion } from './use-mode-switch'

const Country = ({ base }: { base: string }) => {
  const { code, name } = countryLabel(base)
  return (
    <>
      {code && <span className="a3-cc">{code}</span>}
      {name}
    </>
  )
}

/** Services go through different countries: which one to reset them all to. */
export const ModeResetDialog = ({
  open,
  rows,
  countries,
  onClose,
  onKeep,
  onApply,
}: ModeQuestion) => {
  const { t } = useTranslation()
  const [country, setCountry] = useState('')
  const own = rows.filter((row) => row.country !== '')
  const anyAuto = rows.some((row) => row.country === '')

  return (
    <Dialog
      open={open}
      onClose={onClose}
      maxWidth="xs"
      slotProps={{ transition: { onExited: () => setCountry('') } }}
    >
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
              <span className="a3-muted">{t('origami.simple.autoShort')}</span>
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
        <Button onClick={onKeep}>{t('origami.simple.reset.keep')}</Button>
        <Button variant="contained" onClick={() => onApply(country)}>
          {t('origami.simple.reset.apply')}
        </Button>
      </DialogActions>
    </Dialog>
  )
}
