import type { AiWay } from '@/services/bindings'
import getSystem from '@/utils/get-system'

import type { HomeState } from '../home/home-state'

/** macOS writes the proxy through the service and is not tested with this yet (core/ai_guard.rs). */
export const aiOnlyAvailable = () => getSystem() !== 'macos'

export const isAiOnly = (
  verge: { origami_ai_only?: boolean | null } | null | undefined,
) => aiOnlyAvailable() && !!verge?.origami_ai_only

/**
 * Whether the system holds our script with everything else through the VPN too: that is what
 * "Browser" mode looks like while the script stands in for the system proxy.
 */
export const isBrowserScript = (
  auto: { enable: boolean; url: string } | null | undefined,
  serverPort: number,
  corePort: number,
) =>
  !!auto?.enable &&
  // Between them stands the port of the door for AI sites, new on every start.
  auto.url.startsWith(`http://127.0.0.1:${serverPort}/commands/ai/`) &&
  auto.url.endsWith(`/${corePort}/vpn`)

/**
 * What Home adds about AI sites while the switch is on, or nothing where it is plain already.
 * `way`: what the door for AI sites does now, or that they do not come to it (core/ai_guard.rs).
 */
export const aiNote = (state: HomeState, way: AiWay): AiWay | null => {
  if (way === 'bypassed' || way === 'unsupported') return way
  switch (state) {
    // Only the rest of the traffic goes past the core.
    case 'off':
    case 'noTun':
    case 'taken':
      return way
    case 'down':
    case 'conflict':
    case 'noServers':
    case 'direct':
    case 'onlyTelegram':
    case 'partial':
    case 'noTraffic':
    case 'expired':
      return 'closed'
    default:
      return null
  }
}
