import { useSyncExternalStore } from 'react'

import { useSystemProxyState } from '@/hooks/use-system-proxy-state'
import { useSystemState } from '@/hooks/use-system-state'
import { useVerge } from '@/hooks/use-verge'
import { requestService } from '@/services/service-request'

import { syncToTray } from '../tray-sync'

import { switchMode, turnOffFor } from './connect-flow'

export type ConnectMode = 'proxy' | 'tun'

// Most people need the whole computer behind the VPN, so TUN is the default.
const MODE_KEY = 'origami.connectMode'
const listeners = new Set<() => void>()

const readMode = (): ConnectMode => {
  try {
    return localStorage.getItem(MODE_KEY) === 'proxy' ? 'proxy' : 'tun'
  } catch {
    return 'tun'
  }
}

let preferredMode = readMode()
syncToTray({ origami_connect_mode: preferredMode })

const setPreferredMode = (mode: ConnectMode) => {
  preferredMode = mode
  try {
    localStorage.setItem(MODE_KEY, mode)
  } catch {
    // Without storage the choice lasts for this session only.
  }
  syncToTray({ origami_connect_mode: mode })
  listeners.forEach((listener) => listener())
}

const subscribe = (listener: () => void) => {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/** One connect button over the two stock switches: system proxy and TUN. */
export const useConnection = () => {
  const { verge, patchVerge } = useVerge()
  const { indicator: proxyOn, toggleSystemProxy } = useSystemProxyState()
  const { isTunModeAvailable, isLoading } = useSystemState()
  const mode = useSyncExternalStore(
    subscribe,
    () => preferredMode,
    () => preferredMode,
  )

  const tunOn = !!verge?.enable_tun_mode && isTunModeAvailable
  const connected = proxyOn || tunOn
  const activeMode: ConnectMode | null = tunOn
    ? 'tun'
    : proxyOn
      ? 'proxy'
      : null

  const enable = async (target: ConnectMode) => {
    if (target === 'tun') {
      if (!isTunModeAvailable) {
        requestService({
          reason: 'tunNeedsService',
          restore: { enable_tun_mode: true },
        })
        return
      }
      await patchVerge({ enable_tun_mode: true })
    } else {
      await toggleSystemProxy(true)
    }
  }

  const disconnect = async () => {
    if (tunOn) await patchVerge({ enable_tun_mode: false })
    if (proxyOn || verge?.enable_system_proxy) await toggleSystemProxy(false)
  }

  const connect = () => enable(mode)
  /** Undoes connect() right after it, before the switches on screen have caught up. */
  const undoConnect = () => turnOffFor(mode, { patchVerge, toggleSystemProxy })

  const changeMode = (next: ConnectMode) =>
    switchMode({
      next,
      active: activeMode,
      tunReady: isTunModeAvailable,
      remember: setPreferredMode,
      askService: () =>
        requestService({
          reason: 'tunNeedsService',
          restore: { enable_tun_mode: true, enable_system_proxy: false },
          onRestored: () => setPreferredMode('tun'),
        }),
      turnOn: enable,
      turnOff: (old) => turnOffFor(old, { patchVerge, toggleSystemProxy }),
    })

  return {
    mode,
    /** The way in use while the VPN is on (it can be changed elsewhere), the chosen one otherwise. */
    shownMode: activeMode ?? mode,
    connected,
    isLoading,
    tunNeedsService: !isTunModeAvailable,
    connect,
    undoConnect,
    disconnect,
    changeMode,
  }
}
