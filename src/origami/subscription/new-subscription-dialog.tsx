import {
  Button,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
} from '@mui/material'
import dayjs from 'dayjs'
import { useEffect } from 'react'
import { useTranslation } from 'react-i18next'

import { selectProfile } from '@/services/profiles'

import {
  closeSubscriptionChoice,
  hostOf,
  isOurs,
  nameOf,
  settleLinkSubscription,
  useSubscriptionChoice,
} from './new-subscription'

/** A second subscription came while the first one still works: which one to use. */
export const NewSubscriptionDialog = () => {
  const { t } = useTranslation()
  const choice = useSubscriptionChoice()

  // A link may have come before there was a window to hear about it.
  useEffect(() => {
    void settleLinkSubscription()
  }, [])

  if (!choice) return null
  const { current, added } = choice
  const ours = isOurs(added)

  // The name comes with the subscription and can say anything, the server cannot.
  const label = (item: IProfileItem) =>
    ours || !hostOf(item) ? nameOf(item) : `${nameOf(item)} (${hostOf(item)})`

  const until = (item: IProfileItem) =>
    item.extra?.expire
      ? t('origami.home.subscription.until', {
          date: dayjs(item.extra.expire * 1000).format('DD.MM.YYYY'),
        })
      : t('origami.home.subscription.noExpire')

  const switchToNew = () => {
    closeSubscriptionChoice()
    if (added.uid)
      selectProfile(added.uid, false, current.uid, { waitForCore: true })
  }

  return (
    <Dialog open onClose={closeSubscriptionChoice} maxWidth="xs">
      <DialogTitle>{t('origami.newSubscription.title')}</DialogTitle>
      <DialogContent>
        <p>
          {ours
            ? t('origami.newSubscription.lead')
            : t('origami.newSubscription.leadForeign')}
        </p>
        <div className="a3-resetlist">
          <div className="a3-kv">
            <span>
              {t('origami.newSubscription.new', { name: label(added) })}
            </span>
            <span className="a3-muted">{until(added)}</span>
          </div>
          <div className="a3-kv">
            <span>
              {t('origami.newSubscription.old', { name: label(current) })}
            </span>
            <span className="a3-muted">{until(current)}</span>
          </div>
        </div>
        <p>{t('origami.newSubscription.body')}</p>
      </DialogContent>
      <DialogActions>
        <Button
          variant={ours ? 'text' : 'contained'}
          onClick={closeSubscriptionChoice}
        >
          {t('origami.newSubscription.keep')}
        </Button>
        <Button variant={ours ? 'contained' : 'text'} onClick={switchToNew}>
          {t('origami.newSubscription.use')}
        </Button>
      </DialogActions>
    </Dialog>
  )
}
