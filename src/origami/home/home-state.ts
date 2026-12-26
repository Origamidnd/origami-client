import type { LinkState } from '../link-state'

import type { CraneState } from './crane-motion'

/** What the Home state frame says, from the real connection, the link watch and the subscription. */
export type HomeState =
  | 'off'
  | 'connecting'
  | 'disconnecting'
  | 'on'
  | 'checking'
  | 'down'
  | 'noInternet'
  | 'conflict'
  | 'noTun'
  | 'noServers'
  | 'taken'
  | 'direct'
  | 'onlyTelegram'
  | 'partial'
  | 'noTraffic'
  | 'expired'

export const homeState = ({
  connected,
  wanted,
  pending,
  link,
  expired,
  direct,
  tunGrace,
  noTraffic,
  ended,
}: {
  connected: boolean
  /** A switch that needs the core is on, whatever became of the system proxy since. */
  wanted: boolean
  /** The core was asked to connect or disconnect and has not answered yet. */
  pending: 'on' | 'off' | null
  link: LinkState
  expired: boolean
  /** The core is in direct mode: nothing goes through the VPN, whatever the link says. */
  direct: boolean
  /** The adapter has been missing for a moment only: the core may be opening it right now. */
  tunGrace: boolean
  /** The traffic limit is used up, so it is not the server that is silent. */
  noTraffic: boolean
  /** The paid days are over and Telegram is all that is left of the subscription. */
  ended: boolean
}): HomeState => {
  if (pending === 'on') return 'connecting'
  if (pending === 'off') return 'disconnecting'
  // An ended subscription leaves only Telegram open, so the link check passes: say why the rest
  // does not work before anything else. Off or on, renewing is the one thing that helps.
  if (expired) return 'expired'
  // The system proxy is taken away together with the core, so this looks like "off".
  if (link === 'taken') return wanted ? 'taken' : 'off'
  if (!connected) return 'off'
  if (link === 'noServers') return 'noServers'
  if (link === 'noInternet') return 'noInternet'
  if (direct) return 'direct'
  if (link === 'noTun' && tunGrace) return 'connecting'
  if (link === 'down' && noTraffic) return 'noTraffic'
  if (link === 'unknown') return 'checking'
  // With a paid subscription it is the server that lets nothing else through.
  if (link === 'onlyTelegram' && !ended) return 'partial'
  return link === 'ok' ? 'on' : link
}

const LOOKS: Record<
  HomeState,
  { tone: 'ok' | 'warn' | 'danger' | 'neutral'; crane: CraneState }
> = {
  off: { tone: 'neutral', crane: 'off' },
  connecting: { tone: 'neutral', crane: 'connecting' },
  disconnecting: { tone: 'neutral', crane: 'off' },
  on: { tone: 'ok', crane: 'on' },
  checking: { tone: 'neutral', crane: 'connecting' },
  down: { tone: 'danger', crane: 'down' },
  noInternet: { tone: 'warn', crane: 'noInternet' },
  conflict: { tone: 'danger', crane: 'down' },
  noTun: { tone: 'danger', crane: 'down' },
  noServers: { tone: 'danger', crane: 'down' },
  taken: { tone: 'danger', crane: 'down' },
  direct: { tone: 'danger', crane: 'down' },
  onlyTelegram: { tone: 'danger', crane: 'expired' },
  partial: { tone: 'danger', crane: 'down' },
  noTraffic: { tone: 'danger', crane: 'expired' },
  expired: { tone: 'danger', crane: 'expired' },
}

/** The band tint under the crane: green works, grey off or busy, red no link, olive no internet. */
export const bandTone = (state: HomeState) => LOOKS[state].tone

export const craneState = (state: HomeState) => LOOKS[state].crane

type Seen = { state: HomeState; link: LinkState }

const passesLittle = (state: HomeState) =>
  state === 'expired' || state === 'onlyTelegram' || state === 'partial'

const isFirstLook = (state: HomeState) =>
  state === 'connecting' || state === 'checking'

/**
 * Whether the site check on screen is about what was before: the subscription ended, was renewed, or
 * direct mode went away. The servers close a little after the date, so an ended one is looked at again
 * when the link changes. Right after connecting another check runs anyway.
 */
export const checkIsOutdated = (was: Seen, is: Seen) => {
  if (is.state === 'on')
    return passesLittle(was.state) || was.state === 'direct'
  if (!passesLittle(is.state) || isFirstLook(was.state)) return false
  return was.state !== is.state || was.link !== is.link
}
