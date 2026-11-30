import { useEffect, useRef, useState } from 'react'

import { type CraneState, motionFor, type Motion } from './crane-motion'

// The live crane of design A3: the logo bird is one sheet of paper that follows the real state.
// Off = a flat grey sheet; connecting = the facets keep folding and unfolding; on = the crane in the
// brand orange and navy; trouble = the same crane in the trouble colour with a badge (x or !), so
// the state reads by shape too, not only by colour.

const TONE: Record<CraneState, string> = {
  off: 'neutral',
  connecting: 'acc',
  on: 'acc',
  down: 'danger',
  noInternet: 'warn',
  expired: 'mute',
}

// Facets of src/assets/image/icon_light.svg, in drawing order; `n` = navy, `o` = orange.
const FACETS: [string, string][] = [
  ['n1', '165,55 292,425 318,404'],
  ['n2', '165,55 318,404 346,384'],
  ['o1', '292,425 346,384 414,326'],
  ['o2', '292,425 414,326 486,436'],
  ['n1', '262,448 292,425 486,436'],
  ['o1', '262,448 486,436 512,508'],
  ['o1', '98,708 262,448 398,482'],
  ['n1', '98,708 398,482 512,508'],
  ['o2', '262,448 398,482 512,508'],
  ['o1', '486,436 520,236 552,220'],
  ['n1', '486,436 552,220 535,562'],
  ['o2', '520,236 552,220 562,268'],
  ['n1', '552,220 562,268 658,364'],
  ['n2', '541,434 722,418 537,522'],
  ['n1', '541,434 722,418 604,430'],
]

const Crane = () => (
  <g className="a3-crane__cr">
    <g transform="translate(-8.5 -4.6) scale(.1378)">
      {FACETS.map(([tone, points], index) => (
        <polygon
          key={points}
          className={tone}
          points={points}
          style={{ '--i': index } as React.CSSProperties}
        />
      ))}
    </g>
  </g>
)

const SHEET = 'M22 22h52v52H22z'

const Badge = ({ kind }: { kind: 'x' | 'bang' }) => (
  <g className="a3-crane__bd">
    <circle cx="80" cy="80" r="13" />
    <path d={kind === 'x' ? 'M75 75l10 10M85 75 75 85' : 'M80 73v8M80 86v.5'} />
  </g>
)

interface Props {
  state: CraneState
  size?: 'hero' | 'mid' | 'small'
  /** Play the fold once on mount (first launch: "Подписка добавлена"). */
  foldOnMount?: boolean
}

export const CraneMark = ({ state, size = 'hero', foldOnMount }: Props) => {
  const previousRef = useRef(state)
  const [motion, setMotion] = useState<{ kind: Motion; run: number }>(() => ({
    kind: state === 'connecting' ? 'loop' : foldOnMount ? 'fold' : null,
    run: 0,
  }))

  useEffect(() => {
    const previous = previousRef.current
    if (previous === state) return
    previousRef.current = state
    setMotion((current) => ({
      kind: motionFor(previous, state),
      run: current.run + 1,
    }))
  }, [state])

  const kind = motion.kind
  const flat = state === 'off'
  const classes = [
    'a3-crane',
    `a3-crane--${size}`,
    `tone-${TONE[state]}`,
    kind ? `is-${kind}` : '',
  ]
    .filter(Boolean)
    .join(' ')

  return (
    <span className={classes} aria-hidden="true" data-state={state}>
      {/* A new key restarts the CSS animation when the same motion plays again. */}
      <svg key={motion.run} viewBox="0 0 96 96" focusable="false">
        {flat ? (
          <>
            <g className="a3-crane__sheet">
              <path className="f" d={SHEET} />
              <path className="c" d="M22 74 74 22" />
            </g>
            {kind === 'unfold' && (
              <g className="a3-crane__ghost">
                <Crane />
              </g>
            )}
          </>
        ) : (
          <>
            {(kind === 'fold' || kind === 'loop') && (
              <g className="a3-crane__pre">
                <path className="f" d={SHEET} />
              </g>
            )}
            <Crane />
            {(state === 'down' || state === 'expired') && <Badge kind="x" />}
            {state === 'noInternet' && <Badge kind="bang" />}
          </>
        )}
      </svg>
    </span>
  )
}
