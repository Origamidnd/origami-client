import type { LinkState } from '../link-state'

import type { CraneState } from './crane-motion'

/** What the Home state frame says, from the real connection, the link watch and the subscription. */
export type HomeState =
  | 'off'
  | 'connecting'
  | 'disconnecting'
  | 'on'
  | 'down'
  | 'noInternet'
  | 'conflict'
  | 'expired'

export const homeState = ({
  connected,
  pending,
  link,
  expired,
}: {
  connected: boolean
  /** The core was asked to connect or disconnect and has not answered yet. */
  pending: 'on' | 'off' | null
  link: LinkState
  expired: boolean
}): HomeState => {
  if (pending === 'on') return 'connecting'
  if (pending === 'off') return 'disconnecting'
  // An ended subscription leaves only Telegram open, so the link check passes: say why the rest
  // does not work before anything else. Off or on, renewing is the one thing that helps.
  if (expired) return 'expired'
  if (!connected) return 'off'
  if (link === 'noInternet') return 'noInternet'
  if (link === 'down') return 'down'
  if (link === 'conflict') return 'conflict'
  return 'on'
}

/** The band tint under the crane: green works, grey off or busy, red no link, olive no internet. */
export const bandTone = (state: HomeState) =>
  state === 'on'
    ? 'ok'
    : state === 'noInternet'
      ? 'warn'
      : state === 'down' || state === 'conflict' || state === 'expired'
        ? 'danger'
        : 'neutral'

export const craneState = (state: HomeState): CraneState =>
  state === 'disconnecting' ? 'off' : state === 'conflict' ? 'down' : state
