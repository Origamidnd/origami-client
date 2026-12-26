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
 * `canPass`: the core answers, has servers and is not told to send everything direct. Otherwise the
 * door for AI sites is shut (core/ai_guard.rs).
 */
export const aiNote = (
  state: HomeState,
  canPass = true,
): 'through' | 'closed' | null => {
  switch (state) {
    // Only the rest of the traffic goes past the core.
    case 'off':
    case 'noTun':
      return canPass ? 'through' : 'closed'
    case 'down':
    case 'conflict':
    case 'noServers':
    case 'direct':
    case 'onlyTelegram':
    case 'noTraffic':
    case 'expired':
      return 'closed'
    default:
      return null
  }
}
