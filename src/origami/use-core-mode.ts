import { resolveClashMode } from '@/hooks/clash-mode'
import {
  useAppRefreshers,
  useClashConfigData,
} from '@/providers/app-data-context'
import { patchClashMode } from '@/services/cmds'

/** Direct mode sends everything past the VPN; only the running core's own answer counts. */
export const useDirectMode = () => {
  const { clashConfig } = useClashConfigData()
  return resolveClashMode(clashConfig?.mode) === 'direct'
}

export const useBackToRule = () => {
  const { refreshClashConfig } = useAppRefreshers()
  return async () => {
    await patchClashMode('rule')
    await refreshClashConfig()
  }
}
