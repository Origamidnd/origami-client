import { useLocation, useNavigate } from 'react-router'

import { useClashConfigData } from '@/providers/app-data-context'
import { showNotice } from '@/services/notice-service'

import { needsRuleMode } from './core-mode'
import { EXPERT_PATHS, setExpertMode, useExpertMode } from './expert-mode'
import { useBackToRule } from './use-core-mode'

/**
 * Expert mode with what leaving it takes; its switch is in Settings.
 * The simple screens assume rule mode. Leaving expert mode with Global or Direct picked would hide
 * the only switch back while the home screen still says "Protected", so the mode goes back to rule.
 */
export const useExpertToggle = () => {
  const expert = useExpertMode()
  const { clashConfig } = useClashConfigData()
  const backToRule = useBackToRule()
  const { pathname } = useLocation()
  const navigate = useNavigate()

  const setExpert = async (next: boolean) => {
    setExpertMode(next)
    // An expert tab disappears with the mode: go home instead of a page without a tab.
    if (!next && EXPERT_PATHS.has(pathname)) navigate('/')
    const mode = clashConfig?.mode
    if (next || !needsRuleMode(mode)) return
    try {
      await backToRule()
      if (mode) showNotice.info('origami.nav.expertModeReset')
    } catch (error) {
      // An unknown mode means a core that is not running: nothing to say about it.
      if (mode) showNotice.error(error)
    }
  }

  return { expert, setExpert }
}
