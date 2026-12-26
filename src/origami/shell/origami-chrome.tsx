import { Tooltip } from '@mui/material'
import { useRef } from 'react'
import { useTranslation } from 'react-i18next'
import { useLocation, useNavigate } from 'react-router'

import type { DialogRef } from '@/components/base'
import { WindowControls } from '@/components/layout/window-controller'
import { UpdateViewer } from '@/components/setting/mods/update-viewer'
import { useProfiles } from '@/hooks/use-profiles'
import { useUpdate } from '@/hooks/use-update'
import { navItems } from '@/pages/_navigation'
import getSystem from '@/utils/get-system'
import { openExternalUrl } from '@/utils/open-external-url'

import { useProgramTrafficWatch } from '../apps/use-program-traffic'
import { usePublisherJoin } from '../apps/use-publisher-join'
import { SendDiagnosticsDialog } from '../check/send-diagnostics'
import { CoreTroubleDialog } from '../core-trouble/core-trouble-dialog'
import { EXPERT_PATHS, useExpertMode } from '../expert-mode'
import { ORIGAMI_LINKS } from '../links'
import { useLinkBackRefresh } from '../network-recovery'
import { useAutoVariantWatch } from '../servers/auto-variant'
import { useAutoWarmup } from '../servers/auto-warmup'
import { ModeResetDialog } from '../settings/mode-reset-dialog'
import { useModeSwitch } from '../settings/use-mode-switch'
import { markModeAsked, useSimpleModeSync } from '../simple-mode'
import { ForeignLinkDialog } from '../subscription/foreign-link-dialog'
import { NewSubscriptionDialog } from '../subscription/new-subscription-dialog'
import { openSupportChat } from '../support-chat'
import { Ic } from '../ui/icons'
import { useExpiryReminder } from '../use-expiry-reminder'
import { useStartNotices } from '../use-start-notices'

const OS = getSystem()

// The five tabs everyone sees, in the order of design A3; expert mode adds its own after a rule.
const MAIN_PATHS = ['/', '/proxies', '/programs', '/profile', '/settings']

// The logo crane, small, for the title bar.
const BrandMark = () => (
  <svg viewBox="0 0 24 24" aria-hidden="true" className="a3-brand__mark">
    <rect width="24" height="24" rx="4" fill="var(--o-ink)" />
    <path
      d="M3.5 15.5 9.5 12 12 4.5l1.8 7.2 6.7-2.2-5.3 5.3-4.4 5.2.2-4.3z"
      fill="var(--o-sheet)"
    />
    <path
      d="M12 4.5 10.3 16.2"
      stroke="var(--o-ink)"
      strokeWidth="1.2"
      fill="none"
    />
  </svg>
)

const UpdateLink = () => {
  const { t } = useTranslation()
  const viewerRef = useRef<DialogRef>(null)
  const { updateInfo } = useUpdate()

  if (!updateInfo?.available) return null

  return (
    <>
      <UpdateViewer ref={viewerRef} />
      <button
        type="button"
        className="a3-tlink a3-tlink--update"
        onClick={() => viewerRef.current?.open()}
      >
        <i className="a3-tlink__dot" aria-hidden="true" />
        <span className="a3-tlink__tx">
          {t('origami.nav.update', { version: updateInfo.version })}
        </span>
      </button>
    </>
  )
}

// The way to pick a server, within reach on every tab; the expert screens switch in Settings.
const SimpleModeSwitch = () => {
  const { t } = useTranslation()
  // Switching here answers the question Home asks once.
  const mode = useModeSwitch(markModeAsked)

  if (!mode.available) return null

  return (
    <>
      <Tooltip title={t(`origami.nav.${mode.one ? 'simpleOn' : 'simpleOff'}`)}>
        <div className="a3-mode-sw">
          <span aria-hidden="true">{t('origami.nav.simple')}</span>
          <button
            type="button"
            role="switch"
            className="a3-toggle"
            aria-checked={mode.one}
            aria-label={t('origami.nav.simple')}
            onClick={() => mode.choose(!mode.one)}
          />
        </div>
      </Tooltip>
      <ModeResetDialog {...mode.question} />
    </>
  )
}

const TitleBar = ({ decorated }: { decorated: boolean | null }) => {
  const { t } = useTranslation()
  const { current } = useProfiles()
  const supportUrl = current?.support ?? ORIGAMI_LINKS.support
  const controls = decorated === false ? <WindowControls /> : null

  return (
    <header className="a3-titlebar">
      {OS === 'macos' && controls}
      <div className="a3-brand" data-tauri-drag-region="true">
        <BrandMark />
        <span className="a3-brand__name">OrigamiVPN</span>
      </div>
      <div className="a3-titlebar__drag" data-tauri-drag-region="true" />
      <UpdateLink />
      <SimpleModeSwitch />
      <nav className="a3-tlinks" aria-label={t('origami.nav.links')}>
        <button
          type="button"
          className="a3-tlink"
          title={t('origami.nav.supportHint')}
          aria-label={t('origami.nav.supportHint')}
          onClick={() => void openSupportChat(supportUrl)}
        >
          <Ic name="plane" />
          <span className="a3-tlink__tx">{t('origami.nav.support')}</span>
        </button>
        <button
          type="button"
          className="a3-tlink"
          title={t('origami.nav.cabinetHint')}
          aria-label={t('origami.nav.cabinetHint')}
          onClick={() => void openExternalUrl(ORIGAMI_LINKS.cabinet)}
        >
          <Ic name="person" />
          <span className="a3-tlink__tx">{t('origami.nav.cabinet')}</span>
        </button>
      </nav>
      {OS !== 'macos' && controls && <div className="a3-win">{controls}</div>}
    </header>
  )
}

const Tabs = () => {
  const { t } = useTranslation()
  const expert = useExpertMode()
  const { pathname } = useLocation()
  const navigate = useNavigate()
  const byPath = new Map(navItems.map((item) => [item.path, item]))
  const extra = navItems.filter((item) => EXPERT_PATHS.has(item.path))

  const tab = (path: string, className: string) => {
    const item = byPath.get(path)
    if (!item) return null
    const active = pathname === path
    return (
      <button
        key={path}
        type="button"
        className={className}
        aria-current={active ? 'page' : undefined}
        onClick={() => navigate(path)}
      >
        {t(item.label)}
      </button>
    )
  }

  return (
    <nav className="a3-tabs" aria-label={t('origami.nav.tabs')}>
      {MAIN_PATHS.map((path) => tab(path, 'a3-tab'))}
      {expert && (
        <div className="a3-xtabs" aria-label={t('origami.nav.expertTabs')}>
          {extra.map((item) => tab(item.path, 'a3-tab a3-tab--x'))}
        </div>
      )}
    </nav>
  )
}

// Background reminders and the dialogs they open: the chrome is mounted while the window is open.
const BackgroundJobs = () => {
  useExpiryReminder()
  useStartNotices()
  useAutoVariantWatch()
  useSimpleModeSync()
  useLinkBackRefresh()
  useAutoWarmup()
  useProgramTrafficWatch()
  usePublisherJoin()
  return (
    <>
      <CoreTroubleDialog />
      <SendDiagnosticsDialog />
      <ForeignLinkDialog />
      <NewSubscriptionDialog />
    </>
  )
}

/** Design A3 window chrome: the title bar with links and the tabs under it, no side menu. */
export const OrigamiChrome = ({ decorated }: { decorated: boolean | null }) => (
  <>
    <BackgroundJobs />
    <TitleBar decorated={decorated} />
    <Tabs />
  </>
)
