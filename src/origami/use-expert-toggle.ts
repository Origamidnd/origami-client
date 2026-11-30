import { useLocation, useNavigate } from 'react-router'

import {
  useAppRefreshers,
  useClashConfigData,
} from '@/providers/app-data-context'
import { patchClashMode } from '@/services/cmds'
import { showNotice } from '@/services/notice-service'

import { EXPERT_PATHS, setExpertMode, useExpertMode } from './expert-mode'

/**
 * Expert mode with what leaving it takes: the title bar switch and the one in Settings share it.
 * The simple screens assume rule mode. Leaving expert mode with Global or Direct picked would hide
 * the only switch back while the home screen still says "Protected", so the mode goes back to rule.
 */
export const useExpertToggle = () => {
  const expert = useExpertMode()
  const { clashConfig } = useClashConfigData()
  const { refreshClashConfig } = useAppRefreshers()
  const { pathname } = useLocation()
  const navigate = useNavigate()

  const setExpert = async (next: boolean) => {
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

  return { expert, setExpert }
}
