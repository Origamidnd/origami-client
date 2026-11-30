import { useRef } from 'react'
import { useTranslation } from 'react-i18next'
import { useLocation, useNavigate } from 'react-router'

import { DialogRef } from '@/components/base'
import { WindowControls } from '@/components/layout/window-controller'
import { UpdateViewer } from '@/components/setting/mods/update-viewer'
import { useProfiles } from '@/hooks/use-profiles'
import { useUpdate } from '@/hooks/use-update'
import { navItems } from '@/pages/_navigation'
import {
  useAppRefreshers,
  useClashConfigData,
} from '@/providers/app-data-context'
import { patchClashMode } from '@/services/cmds'
import { showNotice } from '@/services/notice-service'
import getSystem from '@/utils/get-system'
import { openExternalUrl } from '@/utils/open-external-url'

import { useProgramTrafficWatch } from '../apps/use-program-traffic'
import { usePublisherJoin } from '../apps/use-publisher-join'
import { SendDiagnosticsDialog } from '../check/send-diagnostics'
import { CoreTroubleDialog } from '../core-trouble/core-trouble-dialog'
import { EXPERT_PATHS, setExpertMode, useExpertMode } from '../expert-mode'
import { ORIGAMI_LINKS } from '../links'
import { useLinkBackRefresh } from '../network-recovery'
import { useAutoVariantWatch } from '../servers/auto-variant'
import { useAutoWarmup } from '../servers/auto-warmup'
import { openSupportChat } from '../support-chat'
import { Ic } from '../ui/icons'
import { useExpiryReminder } from '../use-expiry-reminder'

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

const ExpertSwitch = () => {
  const { t } = useTranslation()
  const expert = useExpertMode()
  const { clashConfig } = useClashConfigData()
  const { refreshClashConfig } = useAppRefreshers()
  const { pathname } = useLocation()
  const navigate = useNavigate()

  // The simple screens assume rule mode. Leaving expert mode with Global or Direct picked would hide
  // the only switch back while the home screen still says "Protected".
  const toggle = async () => {
    const next = !expert
    setExpertMode(next)
    // An expert tab disappears with the mode: go home instead of a page without a tab.
    if (!next && EXPERT_PATHS.has(pathname)) navigate('/')
    const mode = clashConfig?.mode?.toLowerCase()
    if (next || !mode || mode === 'rule') return
    try {
      await patchClashMode('rule')
      await refreshClashConfig()
      showNotice.info('origami.nav.expertModeReset')
    } catch (error) {
      showNotice.error(error)
    }
  }

  return (
    <div className="a3-expert-sw">
      <span aria-hidden="true">{t('origami.nav.expert')}</span>
      <button
        type="button"
        role="switch"
        className="a3-toggle"
        aria-checked={expert}
        aria-label={t('origami.nav.expert')}
        onClick={() => void toggle()}
      />
    </div>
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
      <ExpertSwitch />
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
  useAutoVariantWatch()
  useLinkBackRefresh()
  useAutoWarmup()
  useProgramTrafficWatch()
  usePublisherJoin()
  return (
    <>
      <CoreTroubleDialog />
      <SendDiagnosticsDialog />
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
