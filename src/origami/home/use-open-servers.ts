import { useNavigate } from 'react-router'

import { useProxiesData } from '@/providers/app-data-context'

import { resolveCurrent } from '../current-server'
import type { FocusGroupState } from '../use-focus-group'

export const useCurrentServer = () => {
  const { proxyView } = useProxiesData()
  return proxyView ? resolveCurrent(proxyView) : null
}

/** Opens the Servers tab on the service the home plate shows. */
export const useOpenServers = () => {
  const navigate = useNavigate()
  const current = useCurrentServer()
  return () => {
    const state: FocusGroupState = { origamiFocusGroup: current?.group.name }
    navigate('/proxies', { state })
  }
}

/**
 * Opens the Servers tab with the picker of the group that carries a service; a subscription without
 * that group falls back to the one the home plate shows.
 */
export const useOpenService = () => {
  const navigate = useNavigate()
  const { proxyView } = useProxiesData()
  const current = useCurrentServer()
  return (groupName: string) => {
    const known = proxyView?.groups.some((group) => group.name === groupName)
    const state: FocusGroupState = {
      origamiFocusGroup: known ? groupName : current?.group.name,
    }
    navigate('/proxies', { state })
  }
}
