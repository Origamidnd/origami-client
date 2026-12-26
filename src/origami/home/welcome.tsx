import { readText } from '@tauri-apps/plugin-clipboard-manager'
import { useLockFn } from 'ahooks'
import dayjs from 'dayjs'
import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { useProfiles } from '@/hooks/use-profiles'
import { useAppRefreshers } from '@/providers/app-data-context'
import { enhanceProfiles, importProfile } from '@/services/cmds'
import { mutate } from '@/services/mutate'
import { showNotice } from '@/services/notice-service'
import { openExternalUrl } from '@/utils/open-external-url'

import firstLaunchArt from '../assets/first-launch.webp'
import { CHECK_TARGETS } from '../check/targets'
import { useClockSkew } from '../clock-skew'
import { explainSubscriptionError } from '../errors'
import { ORIGAMI_LINKS } from '../links'
import { pluralDays } from '../plural-days'
import { ModeChoice } from '../settings/mode-choice'
import { markModeAsked } from '../simple-mode'
import { linkKind } from '../subscription/link-kind'
import { addedStage, daysLeft } from '../subscription-status'
import { Gl, Ic, type IconName } from '../ui/icons'
import { setWelcomeHeld } from '../welcome-hold'

import { CraneMark } from './crane-mark'
import { useConnection } from './use-connection'

// The four services the check on Home looks at, in the same order and with the same icons.
const CHECKS: { id: string; icon: IconName }[] = [
  { id: 'youtube', icon: 'play' },
  { id: 'instagram', icon: 'camera' },
  { id: 'telegram', icon: 'plane' },
  { id: 'chatgpt', icon: 'spark' },
]

type Phase = 'idle' | 'adding' | 'added'

const Steps = ({ texts, current }: { texts: string[]; current: number }) => {
  const { t } = useTranslation()
  return (
    <ol className="a3-steps">
      {texts.map((text, index) => {
        const done = index < current
        const now = index === current
        return (
          <li
            key={text}
            className={`a3-step${now ? ' is-cur' : ''}${done ? ' is-done' : ''}`}
            aria-current={now ? 'step' : undefined}
          >
            <span className="a3-step__n">
              <i aria-hidden="true">{done ? <Gl name="check" /> : index + 1}</i>
              <span className="a3-step__w">
                {done
                  ? t('origami.welcome.steps.done')
                  : now
                    ? t('origami.welcome.steps.now')
                    : t('origami.welcome.steps.later')}
              </span>
            </span>
            <span>{text}</span>
          </li>
        )
      })}
    </ol>
  )
}

/** First run: sign in through the cabinet or paste a subscription link, then switch the VPN on. */
export const Welcome = () => {
  const { t, i18n } = useTranslation()
  const { profiles, current, mutateProfiles } = useProfiles()
  const { refreshAll } = useAppRefreshers()
  const { connect, connected, disconnect } = useConnection()
  const skew = useClockSkew()
  const [url, setUrl] = useState('')
  const [fromClipboard, setFromClipboard] = useState(false)
  const [phase, setPhase] = useState<Phase>('idle')
  const [error, setError] = useState<string | null>(null)
  const [added, setAdded] = useState({ url: '', at: 0 })
  const [connecting, setConnecting] = useState(false)

  useEffect(() => {
    let cancelled = false
    readText()
      .then((text) => {
        const value = text?.trim() ?? ''
        if (!cancelled && linkKind(value) === 'subscription') {
          setUrl((prev) => prev || value)
          setFromClipboard(true)
        }
      })
      .catch(() => {})
    return () => {
      cancelled = true
    }
  }, [])

  // Leaving the screen ends the hold: next time Home shows itself.
  useEffect(() => () => setWelcomeHeld(false), [])

  const paste = useLockFn(async () => {
    const value = (await readText().catch(() => ''))?.trim() ?? ''
    if (!value) {
      setError(t('origami.welcome.pasteEmpty'))
      return
    }
    setUrl(value)
    setFromClipboard(linkKind(value) === 'subscription')
    setError(null)
  })

  const add = useLockFn(async () => {
    const value = url.trim()
    if (!value) {
      setError(t('origami.welcome.empty'))
      return
    }
    const kind = linkKind(value)
    if (kind === 'bot') {
      setError(t('origami.welcome.botLink'))
      return
    }
    if (kind !== 'subscription') {
      setError(t('origami.welcome.invalidLink'))
      return
    }
    setError(null)
    setPhase('adding')
    try {
      await mutate(() => importProfile(value), {
        id: 'import-profile',
        errorNotice: false,
      })
      // Keep this screen for "Подписка добавлена" once Home sees the subscription.
      setWelcomeHeld(true)
      // The first imported subscription becomes current; the core has to load it.
      await enhanceProfiles()
      await mutateProfiles()
      await refreshAll()
      setAdded({ url: value, at: Date.now() })
      setPhase('added')
    } catch (err) {
      setWelcomeHeld(false)
      const reason = explainSubscriptionError(err)
      const detail =
        typeof err === 'string' ? err : err instanceof Error ? err.message : ''
      setError(
        reason
          ? t(reason)
          : detail
            ? t('origami.welcome.addFailedDetail', { detail })
            : t('origami.welcome.addFailed'),
      )
      setPhase('idle')
    }
  })

  const switchOn = useLockFn(async () => {
    // Whatever is marked in "Как выбирать сервер" stays; Home does not ask again.
    markModeAsked()
    setConnecting(true)
    try {
      await connect()
    } catch (err) {
      showNotice.error(err)
    } finally {
      setConnecting(false)
      // Home takes over: it shows the state, the check and the server from here on.
      setWelcomeHeld(false)
    }
  })

  const login = () => void openExternalUrl(ORIGAMI_LINKS.appLogin)
  const adding = phase === 'adding'
  const linkMode = fromClipboard && !error

  if (phase === 'added') {
    const profile =
      profiles?.items?.find((item) => item.url === added.url) ?? current
    const expire = profile?.extra?.expire
    const name = profile?.name ?? 'OrigamiVPN'
    const stage = addedStage(expire, added.at, skew)
    const left = expire ? daysLeft(expire, added.at) : 0
    const line =
      expire && stage === 'paid'
        ? t('origami.welcome.addedLine', {
            name,
            days:
              left === 0
                ? t('origami.home.subscription.lessThanDay')
                : pluralDays(left, i18n.language, t as never),
            date: dayjs(expire * 1000).format('DD.MM.YYYY'),
          })
        : stage === 'expired'
          ? `${name}. ${t('origami.reminder.expired')}`
          : t('origami.welcome.addedLineNoDate', { name })

    return (
      <div className="a3-first">
        <section
          className="a3-first__main"
          aria-label={t('origami.welcome.label')}
        >
          <div className="a3-first__statebox">
            <CraneMark state="on" size="mid" foldOnMount />
            <h1 className="a3-state-word is-long">
              {t('origami.welcome.added')}
            </h1>
          </div>
          <p className="a3-first__line">{line}</p>
          <Steps
            current={2}
            texts={[
              t('origami.welcome.steps.addLink'),
              t('origami.welcome.steps.serversLoad'),
              t('origami.welcome.steps.connect'),
            ]}
          />
          <div className="a3-first__mode">
            <b>{t('origami.simple.choice.question')}</b>
            <ModeChoice />
          </div>
          <div className="a3-power-row">
            <button
              type="button"
              className="a3-btn a3-btn--lg a3-btn--primary"
              disabled={connecting}
              aria-busy={connecting || undefined}
              onClick={() => void switchOn()}
            >
              <Ic name="power" />
              {connecting
                ? t('origami.home.state.connecting')
                : t('origami.home.state.connect')}
            </button>
          </div>
          <hr className="a3-crease" />
          <div className="a3-ev-head">
            <span className="a3-ev-head__sum">
              {t('origami.welcome.afterConnect')}
            </span>
          </div>
          <ul className="a3-checks">
            {CHECKS.map(({ id, icon }) => {
              const target = CHECK_TARGETS.find((item) => item.id === id)
              if (!target) return null
              return (
                <li key={id} className="a3-chk is-idle">
                  <span className="a3-chk__nm">
                    <Ic name={icon} />
                    {target.name}
                  </span>
                  <span className="a3-chk__rs">
                    {t('origami.welcome.checkLater')}
                  </span>
                </li>
              )
            })}
          </ul>
          <p className="a3-meta a3-first__foot">
            {t('origami.welcome.closeHint')}
          </p>
        </section>
        <img className="a3-first__art" src={firstLaunchArt} alt="" />
      </div>
    )
  }

  const hint = error ? (
    <div className="a3-errline" id="a3-first-err" role="alert">
      <Gl name="cross" />
      <span>{error}</span>
    </div>
  ) : adding ? (
    <p className="a3-meta a3-first__hint" role="status">
      {t('origami.welcome.addingHint')}
    </p>
  ) : linkMode ? (
    <p className="a3-meta a3-first__hint">
      <Gl name="check" className="a3-ok" />
      <span>{t('origami.welcome.fromClipboard')}</span>
    </p>
  ) : (
    <p className="a3-meta a3-first__hint">{t('origami.welcome.linkHint')}</p>
  )

  return (
    <div className="a3-first">
      <section
        className="a3-first__main"
        aria-label={t('origami.welcome.label')}
      >
        {/* The last subscription was removed with the VPN on: without this only the tray turns it off. */}
        {connected && !adding && (
          <div
            className="a3-frame a3-notice is-warn a3-first__on"
            role="status"
          >
            <span className="a3-notice__txt">{t('origami.welcome.vpnOn')}</span>
            <button
              type="button"
              className="a3-btn"
              onClick={() =>
                void disconnect().catch((err) => showNotice.error(err))
              }
            >
              <Ic name="power" />
              {t('origami.home.state.disconnect')}
            </button>
          </div>
        )}
        <h1 className="a3-first__hello">{t('origami.welcome.title')}</h1>
        <p className="a3-first__line">
          {linkMode ? t('origami.welcome.leadClip') : t('origami.welcome.lead')}
        </p>
        <Steps
          current={0}
          texts={
            linkMode
              ? [
                  t('origami.welcome.steps.linkFound'),
                  t('origami.welcome.steps.serversLoad'),
                  t('origami.welcome.steps.connect'),
                ]
              : [
                  t('origami.welcome.steps.login'),
                  t('origami.welcome.steps.appears'),
                  t('origami.welcome.steps.connect'),
                ]
          }
        />
        {linkMode ? (
          <p className="a3-meta">
            {t('origami.welcome.noLink')}{' '}
            <button
              type="button"
              className="a3-link"
              disabled={adding}
              onClick={login}
            >
              {t('origami.welcome.login')}
            </button>{' '}
            {t('origami.welcome.noLinkTail')}
          </p>
        ) : (
          <>
            <div className="a3-power-row">
              <button
                type="button"
                className="a3-btn a3-btn--lg a3-btn--primary"
                onClick={login}
              >
                <Ic name="plane" />
                {t('origami.welcome.login')}
              </button>
            </div>
            <p className="a3-meta a3-first__under">
              {t('origami.welcome.loginHint')}
            </p>
          </>
        )}

        <hr className="a3-crease" />

        <div className="a3-first__linkhead">
          <label htmlFor="a3-first-link">
            <b>
              {linkMode
                ? t('origami.welcome.linkLabel')
                : t('origami.welcome.linkLabelOr')}
            </b>
          </label>
          <span className="a3-meta">
            {t('origami.welcome.noSubscription')}{' '}
            <button
              type="button"
              className="a3-link"
              onClick={() => void openExternalUrl(ORIGAMI_LINKS.bot)}
            >
              {t('origami.welcome.openBot')}
            </button>
          </span>
        </div>
        <div className="a3-first__linkrow">
          <span className={`a3-input${error ? ' a3-input--err' : ''}`}>
            <input
              id="a3-first-link"
              value={url}
              placeholder="https://sub.origamivpn.pro/…"
              spellCheck={false}
              autoComplete="off"
              disabled={adding}
              aria-invalid={error ? true : undefined}
              aria-describedby={error ? 'a3-first-err' : undefined}
              onChange={(event) => {
                setUrl(event.target.value)
                setFromClipboard(false)
                setError(null)
              }}
              onKeyDown={(event) => {
                if (event.key === 'Enter') void add()
              }}
            />
            <button
              type="button"
              className="a3-btn a3-btn--quiet a3-first__paste"
              disabled={adding}
              onClick={() => void paste()}
            >
              <Ic name="paste" />
              {t('origami.welcome.paste')}
            </button>
          </span>
          <button
            type="button"
            className={`a3-btn a3-btn--lg${linkMode ? ' a3-btn--primary' : ''}`}
            disabled={adding}
            aria-busy={adding || undefined}
            onClick={() => void add()}
          >
            {adding ? t('origami.welcome.adding') : t('origami.welcome.add')}
          </button>
        </div>
        {hint}
      </section>
      <img className="a3-first__art" src={firstLaunchArt} alt="" />
    </div>
  )
}
