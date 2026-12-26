import dayjs from 'dayjs'
import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useLocation, useNavigate } from 'react-router'

import { QrViewer } from '@/components/profile/qr-viewer'
import { useProfiles } from '@/hooks/use-profiles'
import { patchProfile } from '@/services/cmds'
import { mutate } from '@/services/mutate'
import { showNotice } from '@/services/notice-service'
import { openExternalUrl } from '@/utils/open-external-url'

import { useClockSkew } from '../clock-skew'
import { useExpertMode } from '../expert-mode'
import { formatBytes } from '../format-bytes'
import { useLinkState } from '../link-state'
import { ORIGAMI_LINKS } from '../links'
import { pluralDays } from '../plural-days'
import {
  daysLeft,
  inGrace,
  isOrigami,
  stageByClock,
} from '../subscription-status'
import { Ic } from '../ui/icons'
import { useNow } from '../use-now'
import { useRefreshSubscription } from '../use-refresh-subscription'

// Minutes, as the profile stores them.
const INTERVALS = [6 * 60, 12 * 60, 24 * 60]
const DEFAULT_INTERVAL = 12 * 60

/** The link a phone app reads from the QR code, with the name it should show. */
const qrLink = (url: string, name?: string | null) =>
  name
    ? `${url}${url.includes('?') ? '&' : '?'}name=${encodeURIComponent(name)}`
    : url

/**
 * The form of the subscription in use, under its title line: term, traffic, server-list updates and
 * a QR code for other devices. Home opens this page with `{ origamiQr: true }` to show the QR code.
 */
export const OrigamiSubscription = ({ item }: { item: IProfileItem }) => {
  const { t, i18n } = useTranslation()
  const navigate = useNavigate()
  const { pathname, state } = useLocation()
  const { mutateProfiles } = useProfiles()
  const { refresh, updating, done } = useRefreshSubscription(item)
  const expert = useExpertMode()
  const now = useNow()
  const skew = useClockSkew()
  const onlyTelegram = inGrace(useLinkState(), item, now)
  // Home links here with `{ origamiQr: true }`: the QR code opens at once, and the state is
  // dropped so that coming back to this page later does not open it again.
  const askedForQr = !!(state as { origamiQr?: boolean } | null)?.origamiQr
  const [qrOpen, setQrOpen] = useState(() => askedForQr && !!item.url)
  useEffect(() => {
    if (askedForQr) navigate(pathname, { replace: true, state: null })
  }, [askedForQr, navigate, pathname])

  if (item.type !== 'remote') return null

  const extra = item.extra
  const stage = stageByClock(extra?.expire, now, skew)
  const left = extra?.expire ? daysLeft(extra.expire, now) : null
  const upload = extra?.upload ?? 0
  const download = extra?.download ?? 0
  const used = upload + download
  const total = extra?.total ?? 0
  const date = extra?.expire
    ? dayjs(extra.expire * 1000).format('DD.MM.YYYY')
    : null

  const option: IProfileOption = item.option ?? {}
  // The core runs the update timer only with an interval set, so no interval means off.
  const autoUpdate =
    (option.allow_auto_update ?? true) && !!option.update_interval
  const interval = option.update_interval || DEFAULT_INTERVAL
  const intervals = INTERVALS.includes(interval)
    ? INTERVALS
    : [...INTERVALS, interval].sort((a, b) => a - b)

  const patchOption = async (patch: IProfileOption) => {
    const uid = item.uid
    if (!uid) return
    try {
      await mutate(
        () => patchProfile(uid, { option: { ...option, ...patch } }),
        {
          id: `patch-profile:${uid}`,
          errorNotice: false,
        },
      )
      await mutateProfiles()
    } catch (error) {
      showNotice.error(error)
    }
  }

  // By such a clock the days would come out too few, so only the date is shown.
  const clockAhead = skew === 'ahead' && !!date
  const days =
    stage === 'expired'
      ? t('origami.home.subscription.expired')
      : clockAhead
        ? t('origami.home.subscription.until', { date })
        : left === null
          ? t('origami.home.subscription.noExpire')
          : left === 0
            ? t('origami.home.subscription.lessThanDay')
            : pluralDays(left, i18n.language, t as never)
  const daysTone =
    stage === 'expired'
      ? ' a3-danger'
      : stage === 'soon' || stage === 'lastDay'
        ? ' a3-warn'
        : ''

  return (
    <div className="a3-subform">
      <span className="a3-subform__l">{t('origami.subscription.term')}</span>
      <div className="a3-subform__v">
        <span className="a3-subform__grow">
          <b className={`a3-num${daysTone}`}>{days}</b>
          {date &&
            !clockAhead &&
            `, ${
              stage === 'expired'
                ? t('origami.home.subscription.wasUntil', { date })
                : onlyTelegram
                  ? t('origami.home.subscription.telegramUntil', { date })
                  : t('origami.home.subscription.until', { date })
            }`}
        </span>
        {isOrigami(item.url) && (
          <>
            <button
              type="button"
              className="a3-btn a3-btn--quiet"
              onClick={() => void openExternalUrl(ORIGAMI_LINKS.bot)}
            >
              {t('origami.subscription.viaBot')}
            </button>
            <button
              type="button"
              className="a3-btn"
              onClick={() => void openExternalUrl(ORIGAMI_LINKS.cabinet)}
            >
              <Ic name="card" />
              {t('origami.home.subscription.renew')}
            </button>
          </>
        )}
      </div>

      <span className="a3-subform__l">{t('origami.subscription.traffic')}</span>
      <div className="a3-subform__v">
        <span className="a3-subform__grow">
          {total > 0
            ? t('origami.subscription.trafficOf', {
                used: formatBytes(used),
                total: formatBytes(total),
              })
            : t('origami.subscription.trafficUnlimited', {
                used: formatBytes(used),
              })}
          <span className="a3-muted">
            {` (${t('origami.subscription.split', {
              down: formatBytes(download),
              up: formatBytes(upload),
            })})`}
          </span>
        </span>
      </div>

      <span className="a3-subform__l">{t('origami.subscription.servers')}</span>
      <div className="a3-subform__v">
        <span className="a3-subform__grow">
          {item.updated
            ? t('origami.subscription.updatedAgo', {
                time: dayjs(item.updated * 1000).fromNow(),
              })
            : t('origami.subscription.neverUpdated')}
        </span>
        {/* Turned off, the list goes stale unnoticed: the switch is for experts, or to turn it back on. */}
        {(expert || !autoUpdate) && (
          <span className="a3-subauto a3-meta">
            <button
              type="button"
              role="switch"
              className="a3-toggle"
              aria-checked={autoUpdate}
              aria-label={t('origami.subscription.auto')}
              onClick={() =>
                void patchOption(
                  autoUpdate
                    ? { allow_auto_update: false }
                    : { allow_auto_update: true, update_interval: interval },
                )
              }
            />
            <span>
              <span aria-hidden="true">
                {t('origami.subscription.autoShort')}
              </span>
              <select
                className="a3-subauto__sel"
                aria-label={t('origami.subscription.interval')}
                value={interval}
                disabled={!autoUpdate}
                onChange={(event) =>
                  void patchOption({
                    update_interval: Number(event.target.value),
                  })
                }
              >
                {intervals.map((minutes) => (
                  <option key={minutes} value={minutes}>
                    {t('origami.subscription.every', {
                      hours: Math.round(minutes / 60),
                    })}
                  </option>
                ))}
              </select>
            </span>
          </span>
        )}
        <button
          type="button"
          className="a3-btn"
          aria-busy={updating}
          disabled={updating}
          onClick={() => void refresh()}
        >
          <Ic name="refresh" className={updating ? 'a3-spin' : undefined} />
          {updating
            ? t('origami.subscription.refreshing')
            : done
              ? t('origami.subscription.refreshed')
              : t('origami.subscription.refresh')}
        </button>
      </div>

      <span className="a3-subform__l">{t('origami.subscription.phone')}</span>
      <div className="a3-subform__v">
        <span className="a3-subform__grow">
          {t('origami.subscription.phoneHint')}
        </span>
        <button
          type="button"
          className="a3-btn"
          disabled={!item.url}
          onClick={() => setQrOpen(true)}
        >
          <Ic name="qr" />
          {t('origami.subscription.showQr')}
        </button>
      </div>

      {qrOpen && item.url && (
        <QrViewer
          open={true}
          value={qrLink(item.url, item.name)}
          onClose={() => setQrOpen(false)}
        />
      )}
    </div>
  )
}
