import { useLockFn } from 'ahooks'
import dayjs from 'dayjs'
import { type ReactNode, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { DialogRef } from '@/components/base'
import { UpdateViewer } from '@/components/setting/mods/update-viewer'
import { useSystemState } from '@/hooks/use-system-state'
import {
  checkAndRememberUpdate,
  readLastCheckTime,
  useUpdate,
} from '@/hooks/use-update'
import { useVerge } from '@/hooks/use-verge'
import { useWindowDecorations } from '@/hooks/use-window'
import { exitApp } from '@/services/cmds'
import { supportedLanguages } from '@/services/i18n'
import { mutate } from '@/services/mutate'
import { showNotice } from '@/services/notice-service'
import { requestService } from '@/services/service-request'
import { openExternalUrl } from '@/utils/open-external-url'
import { version } from '@root/package.json'

import { aiOnlyAvailable } from '../ai/ai-only'
import { openSendDiagnostics } from '../check/send-diagnostics-store'
import { ORIGAMI_LINKS } from '../links'
import { Gl, Ic } from '../ui/icons'
import { useExpertToggle } from '../use-expert-toggle'
import { usePackageManager } from '../use-package-manager'

import { ConnectModeRow } from './connect-mode-row'
import { reinstallAndRestart, serviceRow } from './service-row'

// Native names, so people find their language whatever the current one is.
const LANGUAGE_NAMES: Record<string, string> = {
  ru: 'Русский',
  en: 'English',
  tt: 'Татар',
  de: 'Deutsch',
  es: 'Español',
  pt: 'Português',
  vi: 'Tiếng Việt',
  tr: 'Türkçe',
  fa: 'فارسی',
  ar: 'العربية',
  id: 'Bahasa Indonesia',
  ko: '한국어',
  jp: '日本語',
  zh: '简体中文',
  zhtw: '繁體中文',
}

const THEMES = ['light', 'dark', 'system'] as const

interface RowProps {
  title: string
  hint?: ReactNode
  children?: ReactNode
}

/** One setting: bold title, a muted hint under it, the control on the right. */
const Row = ({ title, hint, children }: RowProps) => (
  <div className="a3-srow">
    <div className="a3-srow__t">
      <b>{title}</b>
      {hint && <span className="a3-meta">{hint}</span>}
    </div>
    {children && <div className="a3-srow__c">{children}</div>}
  </div>
)

/** A group without a frame: its name on the left, the rows on the right. */
const Group = ({ label, children }: { label: string; children: ReactNode }) => (
  <section className="a3-sgroup" aria-label={label}>
    <h2>{label}</h2>
    <div>{children}</div>
  </section>
)

/** A switch with "вкл"/"выкл" next to it, so the state reads without the colour. */
const Toggle = ({
  checked,
  label,
  onChange,
}: {
  checked: boolean
  label: string
  onChange: (value: boolean) => void
}) => {
  const { t } = useTranslation()
  return (
    <>
      <span className="a3-tgw" aria-hidden="true">
        {checked ? t('origami.settings.on') : t('origami.settings.off')}
      </span>
      <button
        type="button"
        role="switch"
        className="a3-toggle"
        aria-checked={checked}
        aria-label={label}
        onClick={() => onChange(!checked)}
      />
    </>
  )
}

/** Settings for everyone; `children` go under the expert switch: the stock settings, when it is on. */
export const OrigamiSettings = ({ children }: { children?: ReactNode }) => {
  const { t } = useTranslation()
  const { verge, patchVerge } = useVerge()
  const { decorated, toggleDecorations } = useWindowDecorations()
  const { runState } = useSystemState()
  const { expert, setExpert } = useExpertToggle()
  const { updateInfo } = useUpdate()
  const updateRef = useRef<DialogRef>(null)
  const packageManager = usePackageManager()
  const [lastCheck, setLastCheck] = useState(readLastCheckTime)

  const patch = (value: Partial<IVergeConfig>) =>
    patchVerge(value).catch((err) => showNotice.error(err))

  const service = serviceRow(runState)
  const serviceOk = service === 'ok'
  const [checking, setChecking] = useState(false)

  const fixService = useLockFn(async () => {
    if (service === 'missing' || service === 'checking') {
      requestService({ reason: 'tunNeedsService' })
      return
    }
    showNotice.info('settings.statuses.clashService.installing')
    try {
      const result = await reinstallAndRestart()
      if (result.status === 'sidecar') {
        showNotice.warning(
          'settings.feedback.notifications.clashService.permissionFallback',
          { reason: result.reason },
          0,
        )
      } else if (result.status === 'done') {
        showNotice.success('origami.settings.service.reinstalled')
      }
    } catch (err) {
      showNotice.error(err)
    }
  })

  const checkUpdate = useLockFn(async () => {
    setChecking(true)
    try {
      const info = await checkAndRememberUpdate()
      setLastCheck(readLastCheckTime())
      if (info?.available && packageManager) {
        // The built-in updater cannot install over a pacman package: send people to the release.
        showNotice.info('origami.settings.updates.newPackage', {
          version: info.version,
        })
        void openExternalUrl(ORIGAMI_LINKS.releases)
      } else if (info?.available) {
        updateRef.current?.open()
      } else {
        showNotice.success('origami.settings.updates.latest')
      }
    } catch (err) {
      console.warn('[Update] check failed:', err)
      showNotice.warning('origami.settings.updates.failed')
    } finally {
      setChecking(false)
    }
  })

  const themeMode = verge?.theme_mode ?? 'system'

  const checkedWhen = (() => {
    if (!lastCheck) return null
    const at = dayjs(lastCheck)
    return at.isSame(dayjs(), 'day')
      ? t('origami.settings.updates.today', { time: at.format('HH:mm') })
      : t('origami.settings.updates.onDate', {
          date: at.format('DD.MM'),
          time: at.format('HH:mm'),
        })
  })()

  const versionHint = packageManager
    ? t('origami.settings.updates.byManager', { manager: packageManager })
    : updateInfo?.available
      ? t('origami.settings.updates.available', {
          version: updateInfo.version,
        })
      : checkedWhen
        ? updateInfo
          ? t('origami.settings.updates.latestChecked', { when: checkedWhen })
          : t('origami.settings.updates.checked', { when: checkedWhen })
        : undefined

  const serviceHint = serviceOk ? (
    <span className="a3-srow__status a3-ok">
      <Gl name="check" />
      {t('origami.settings.service.ok')}
    </span>
  ) : service === 'checking' ? (
    t('origami.settings.service.checking')
  ) : (
    <>
      <span className="a3-srow__status a3-danger">
        <Gl name="cross" />
        {t(`origami.settings.service.${service}`)}
      </span>
      <span className="a3-meta">{t('origami.settings.service.hint')}</span>
    </>
  )

  return (
    <>
      <UpdateViewer ref={updateRef} />

      <div className="a3-head">
        <div className="a3-head__t">
          <h1 className="a3-title">{t('settings.page.title')}</h1>
        </div>
      </div>

      <div className="a3-settings">
        <Group label={t('origami.settings.sections.connection')}>
          <ConnectModeRow />
          {aiOnlyAvailable() && (
            <Row
              title={t('origami.settings.aiOnly.title')}
              hint={t('origami.settings.aiOnly.hint')}
            >
              <Toggle
                label={t('origami.settings.aiOnly.title')}
                checked={verge?.origami_ai_only ?? false}
                onChange={(value) => void patch({ origami_ai_only: value })}
              />
            </Row>
          )}
          <Row
            title={t('origami.settings.autoLaunch.title')}
            hint={t('origami.settings.autoLaunch.hint')}
          >
            <Toggle
              label={t('origami.settings.autoLaunch.title')}
              checked={verge?.enable_auto_launch ?? false}
              onChange={(value) => void patch({ enable_auto_launch: value })}
            />
          </Row>
          <Row
            title={t('origami.settings.silentStart.title')}
            hint={t('origami.settings.silentStart.hint')}
          >
            <Toggle
              label={t('origami.settings.silentStart.title')}
              checked={verge?.enable_silent_start ?? false}
              onChange={(value) => void patch({ enable_silent_start: value })}
            />
          </Row>
          <Row title={t('origami.settings.service.title')} hint={serviceHint}>
            <button
              type="button"
              className={serviceOk ? 'a3-btn a3-btn--quiet' : 'a3-btn'}
              disabled={runState.opInFlight}
              onClick={() => void fixService()}
            >
              {t(
                service === 'missing' || service === 'checking'
                  ? 'origami.settings.service.install'
                  : service === 'outdated'
                    ? 'origami.settings.service.update'
                    : 'origami.settings.service.reinstall',
              )}
            </button>
          </Row>
        </Group>

        <hr className="a3-crease" />

        <Group label={t('origami.settings.sections.look')}>
          <Row title={t('origami.settings.theme.title')}>
            <div
              className="a3-seg"
              role="radiogroup"
              aria-label={t('origami.settings.theme.title')}
            >
              {THEMES.map((mode) => (
                <button
                  key={mode}
                  type="button"
                  role="radio"
                  aria-checked={themeMode === mode}
                  onClick={() => void patch({ theme_mode: mode })}
                >
                  {t(`origami.settings.theme.${mode}`)}
                </button>
              ))}
            </div>
          </Row>
          <Row title={t('origami.settings.language')}>
            <select
              className="a3-sel"
              aria-label={t('origami.settings.language')}
              value={verge?.language ?? 'ru'}
              onChange={(e) => void patch({ language: e.target.value })}
            >
              {supportedLanguages.map((code) => (
                <option key={code} value={code}>
                  {LANGUAGE_NAMES[code] ?? code}
                </option>
              ))}
            </select>
          </Row>
          <Row
            title={t('origami.settings.titlebar.title')}
            hint={t('origami.settings.titlebar.hint')}
          >
            <Toggle
              label={t('origami.settings.titlebar.title')}
              checked={decorated === true}
              onChange={() => void toggleDecorations()}
            />
          </Row>
        </Group>

        <hr className="a3-crease" />

        <Group label={t('origami.settings.sections.updates')}>
          <Row
            title={t('origami.settings.updates.version', { version })}
            hint={versionHint}
          >
            <button
              type="button"
              className="a3-btn"
              disabled={checking}
              aria-busy={checking}
              onClick={() => void checkUpdate()}
            >
              {t(
                checking
                  ? 'origami.settings.updates.checking'
                  : 'origami.settings.updates.check',
              )}
            </button>
          </Row>
          {!packageManager && (
            <Row
              title={t('origami.settings.updates.auto')}
              hint={t('origami.settings.updates.autoHint')}
            >
              <Toggle
                label={t('origami.settings.updates.auto')}
                checked={verge?.auto_check_update ?? true}
                onChange={(value) => void patch({ auto_check_update: value })}
              />
            </Row>
          )}
        </Group>

        <hr className="a3-crease" />

        <Group label={t('origami.settings.sections.help')}>
          <Row
            title={t('origami.settings.help.diagnostics')}
            hint={t('origami.settings.help.diagnosticsHint')}
          >
            <button
              type="button"
              className="a3-btn"
              onClick={() => openSendDiagnostics()}
            >
              <Ic name="send" />
              {t('origami.settings.help.diagnosticsButton')}
            </button>
          </Row>
          <Row
            title={t('origami.settings.help.links')}
            hint={t('origami.settings.help.linksHint')}
          >
            <button
              type="button"
              className="a3-btn a3-btn--quiet"
              onClick={() => void openExternalUrl(ORIGAMI_LINKS.channel)}
            >
              {t('origami.settings.help.channel')}
            </button>
            <button
              type="button"
              className="a3-btn a3-btn--quiet"
              onClick={() => void openExternalUrl(ORIGAMI_LINKS.site)}
            >
              {t('origami.settings.help.site')}
            </button>
          </Row>
          <Row
            title={t('origami.settings.exit')}
            hint={t('origami.settings.exitHint')}
          >
            <button
              type="button"
              className="a3-btn a3-btn--quiet"
              onClick={() => {
                void mutate(() => exitApp(), {
                  id: 'exit-app',
                  errorNotice: false,
                }).catch(() => {})
              }}
            >
              {t('origami.settings.exit')}
            </button>
          </Row>
        </Group>

        <hr className="a3-crease" />

        <Group label={t('origami.settings.sections.expert')}>
          <Row
            title={t('origami.settings.expert.title')}
            hint={t('origami.settings.expert.hint')}
          >
            <Toggle
              label={t('origami.settings.expert.title')}
              checked={expert}
              onChange={(value) => void setExpert(value)}
            />
          </Row>
          {children}
        </Group>

        <p className="a3-meta a3-sig">
          {t('origami.settings.footer', { version })}
        </p>
      </div>
    </>
  )
}
