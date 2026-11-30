// How the live crane moves between states (crane-mark.tsx).

export type CraneState =
  | 'off'
  | 'connecting'
  | 'on'
  | 'down'
  | 'noInternet'
  | 'expired'

export type Motion = 'fold' | 'loop' | 'unfold' | null

// What to play when the state changes; nothing on the first render, so opening the window with the
// VPN on shows the crane without a fold.
export const motionFor = (previous: CraneState, next: CraneState): Motion => {
  if (next === 'connecting') return 'loop'
  if (next === 'on' && (previous === 'off' || previous === 'connecting'))
    return 'fold'
  if (next === 'off' && previous !== 'off') return 'unfold'
  return null
}
