import dayjs from 'dayjs'
import { useTranslation } from 'react-i18next'
import { useNavigate } from 'react-router'

import { useProfiles } from '@/hooks/use-profiles'
import { openExternalUrl } from '@/utils/open-external-url'

import { useClockSkew } from '../clock-skew'
import { formatBytes } from '../format-bytes'
import { useLinkState } from '../link-state'
import { ORIGAMI_LINKS } from '../links'
import { pluralDays } from '../plural-days'
import { daysLeft, inGrace, stageByClock } from '../subscription-status'
import { Gl, Ic } from '../ui/icons'
import { useNow } from '../use-now'
import { useRefreshSubscription } from '../use-refresh-subscription'
import { useUsageRefresh } from '../use-usage-refresh'

/** Home: days left, traffic, the last update and the way to the QR code for a phone or a TV. */
export const SubscriptionFrame = () => {
  const { t, i18n } = useTranslation()
  const navigate = useNavigate()
  const { current } = useProfiles()
  const now = useNow()
  const skew = useClockSkew()
  const { refresh, updating, done } = useRefreshSubscription()
  useUsageRefresh(current)
  const onlyTelegram = inGrace(useLinkState(), current, now)

  if (!current || current.type !== 'remote') return null

  const extra = current.extra
  const expire = extra?.expire ? dayjs(extra.expire * 1000) : null
  const left = extra?.expire ? daysLeft(extra.expire, now) : null
  const used = (extra?.upload ?? 0) + (extra?.download ?? 0)
  const total = extra?.total ?? 0
  const stage = stageByClock(extra?.expire, now, skew)
  const ending = stage === 'soon' || stage === 'lastDay'
  const expired = stage === 'expired'
  const name = current.name || 'OrigamiVPN'
  const date = expire?.format('DD.MM.YYYY') ?? ''
  // By such a clock the days would come out too few, so only the date is shown.
  const clockAhead = skew === 'ahead' && !!expire

  const days = expired
    ? pluralDays(0, i18n.language, t as never)
    : clockAhead
      ? t('origami.home.subscription.until', { date })
      : left === null
        ? t('origami.home.subscription.noExpire')
        : left === 0
          ? t('origami.home.subscription.lessThanDay')
          : pluralDays(left, i18n.language, t as never)

  const renew = () => void openExternalUrl(ORIGAMI_LINKS.cabinet)

  return (
    <section
      className={`a3-frame a3-fsec a3-sub${ending ? ' is-ending' : ''}${expired ? ' is-expired' : ''}`}
      aria-label={t('origami.home.subscription.titleNamed', { name })}
    >
      <div className="a3-fsec__head">
        <span className="a3-fsec__title">
          <h2 className="a3-meta">
            {t('origami.home.subscription.titleNamed', { name })}
          </h2>
        </span>
        <button
          type="button"
          className="a3-btn a3-btn--quiet"
          onClick={() => navigate('/profile')}
        >
          {t('origami.home.subscription.all')}
          <Ic name="chev" />
        </button>
      </div>
      <div className="a3-days">
        <span className="a3-big">{days}</span>
        {expire && !clockAhead && (
          <span className="a3-muted">
            {expired
              ? t('origami.home.subscription.wasUntil', { date })
              : onlyTelegram
                ? t('origami.home.subscription.telegramUntil', { date })
                : ending
                  ? t('origami.home.subscription.until', { date })
                  : t('origami.home.subscription.paidUntil', { date })}
          </span>
        )}
        {ending && (
          <span className="a3-badge a3-badge--warn">
            <Gl name="bang" />
            {t('origami.home.subscription.ending')}
          </span>
        )}
        {!expired &&
          (ending ? (
            <button
              type="button"
              className="a3-btn a3-btn--primary a3-days__renew"
              onClick={renew}
            >
              <Ic name="card" />
              {t('origami.home.subscription.renew')}
            </button>
          ) : (
            <button
              type="button"
              className="a3-btn a3-btn--quiet a3-days__renew"
              onClick={renew}
            >
              {t('origami.home.subscription.renew')}
            </button>
          ))}
      </div>
      <div className="a3-sub__rows">
        <div className="a3-kv">
          <span className="a3-muted">
            {t('origami.home.subscription.trafficLabel')}
          </span>
          <span>
            {total > 0
              ? t('origami.home.subscription.trafficOf', {
                  used: formatBytes(used),
                  total: formatBytes(total),
                })
              : t('origami.home.subscription.trafficUnlimited', {
                  used: formatBytes(used),
                })}
          </span>
          <span />
        </div>
        <div className="a3-kv">
          <span className="a3-muted">
            {t('origami.home.subscription.updatedLabel')}
          </span>
          <span>
            {current.updated
              ? dayjs(current.updated * 1000).fromNow()
              : t('origami.home.subscription.never')}
          </span>
          <button
            type="button"
            className="a3-iconbtn"
            disabled={updating}
            aria-label={t('origami.home.subscription.refresh')}
            title={t('origami.home.subscription.refresh')}
            onClick={refresh}
          >
            {done ? (
              <Gl name="check" />
            ) : (
              <Ic name="refresh" className={updating ? 'a3-spin' : undefined} />
            )}
          </button>
        </div>
      </div>
      <div className="a3-devices a3-meta">
        <Ic name="qr" />
        <span>{t('origami.home.subscription.devices')}</span>
        <button
          type="button"
          className="a3-btn a3-btn--quiet"
          onClick={() => navigate('/profile', { state: { origamiQr: true } })}
        >
          {t('origami.home.subscription.showQr')}
        </button>
      </div>
    </section>
  )
}
