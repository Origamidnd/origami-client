import { beforeEach, expect, it, vi } from 'vitest'

// Measured delays by server name; 1e6 is how the delay service says "no answer".
const delays = new Map<string, number>()
const delayOf = (name: string) => delays.get(name) ?? -1
vi.mock('@/services/delay', () => ({
  default: { getDelayFix: delayOf, getFreshDelay: delayOf },
}))
vi.mock('@/hooks/use-proxy-selection', () => ({ useProxySelection: vi.fn() }))
vi.mock('@/hooks/use-verge', () => ({ useVerge: vi.fn() }))
vi.mock('@/providers/app-data-context', () => ({
  useAppRefreshers: vi.fn(),
  useProxiesData: vi.fn(),
}))
vi.mock('@/services/notice-service', () => ({ showNotice: { info: vi.fn() } }))

const store = new Map<string, string>()
vi.stubGlobal('localStorage', {
  getItem: (key: string) => store.get(key) ?? null,
  setItem: (key: string, value: string) => void store.set(key, value),
})

const node = (name: string) =>
  ({
    kind: 'node',
    ref: { name },
    node: { name, type: 'Vless' },
  }) as never

const service = (name: string, now: string) =>
  ({
    group: { name, now },
    servers: [
      node('🔷 🇸🇪 Швеция'),
      node('🔷 🇸🇪 Швеция (xHTTP)'),
      node('🔷 🇩🇪 Германия'),
    ],
  }) as never

beforeEach(() => {
  store.clear()
  delays.clear()
  vi.resetModules()
})

it('pins the countries whose variant was already chosen, once', async () => {
  const { pinExistingChoicesOnce, pendingSwitches } = await import(
    './auto-variant'
  )
  pinExistingChoicesOnce([
    service('🎮 Игры', '🔷 🇸🇪 Швеция (xHTTP)'),
    service('▶️ YouTube', '🔷 🇩🇪 Германия'),
  ])

  expect(JSON.parse(store.get('origami.variantPinned') ?? '[]')).toEqual([
    '🇸🇪 Швеция',
  ])
  expect(pendingSwitches([service('🎮 Игры', '🔷 🇸🇪 Швеция (xHTTP)')])).toEqual(
    [],
  )
})

it('does nothing the second time', async () => {
  store.set('origami.variantPinnedExisting', '1')
  const { pinExistingChoicesOnce } = await import('./auto-variant')
  pinExistingChoicesOnce([service('🎮 Игры', '🔷 🇸🇪 Швеция (xHTTP)')])

  expect(store.has('origami.variantPinned')).toBe(false)
})

const move = (group: string, to: string) =>
  ({ group: { name: group }, country: {}, to: { name: to } }) as never

it('does not switch on a single ping spike that the second measurement does not repeat', async () => {
  const { confirmedSwitches } = await import('./auto-variant')
  const first = [move('🎮 Игры', '🔷 🇸🇪 Швеция (gRPC)')]
  expect(confirmedSwitches(first, [])).toEqual([])
  // The second measurement prefers another variant: still no move on the strength of one sample.
  expect(
    confirmedSwitches(first, [move('🎮 Игры', '🔷 🇸🇪 Швеция (xHTTP)')]),
  ).toEqual([])
})

it('switches when the second measurement agrees', async () => {
  const { confirmedSwitches } = await import('./auto-variant')
  const first = [
    move('🎮 Игры', '🔷 🇸🇪 Швеция (gRPC)'),
    move('▶️ YouTube', '🔷 🇩🇪 Германия'),
  ]
  const second = [move('🎮 Игры', '🔷 🇸🇪 Швеция (gRPC)')]
  expect(confirmedSwitches(first, second)).toEqual(second)
})

const SE = '🔷 🇸🇪 Швеция'
const SE_X = '🔷 🇸🇪 Швеция (xHTTP)'

const MEASURING = -2

it('looks again when the server went silent and its country may still answer', async () => {
  const { needsRecheck } = await import('./auto-variant')
  delays.set(SE, 1e6).set(SE_X, 95)
  expect(needsRecheck(service('🎮 Игры', SE))).toBe(true)
  // Never measured: no reason yet to call the whole country silent.
  delays.delete(SE_X)
  expect(needsRecheck(service('🎮 Игры', SE))).toBe(true)
})

it('does not hurry when the server answers or the whole country is silent', async () => {
  const { needsRecheck, pendingSwitches } = await import('./auto-variant')
  // Slower than its neighbour: a move for the regular check, not a reason to look at once.
  delays.set(SE, 300).set(SE_X, 90)
  expect(pendingSwitches([service('🎮 Игры', SE)])).toHaveLength(1)
  expect(needsRecheck(service('🎮 Игры', SE))).toBe(false)

  delays.set(SE, 1e6).set(SE_X, 1e6)
  expect(needsRecheck(service('🎮 Игры', SE))).toBe(false)
})

it('does not call the country silent while its servers are measured again', async () => {
  const { hasOtherWay } = await import('./auto-variant')
  delays.set(SE, MEASURING).set(SE_X, MEASURING)
  expect(hasOtherWay(service('🎮 Игры', SE))).toBe(true)
  delays.set(SE_X, 1e6)
  expect(hasOtherWay(service('🎮 Игры', SE))).toBe(false)
})

it('keeps a server picked by hand even when it goes silent', async () => {
  delays.set(SE, 1e6).set(SE_X, 95)
  const { needsRecheck, setVariantPinned } = await import('./auto-variant')
  setVariantPinned('🇸🇪 Швеция', true)
  expect(needsRecheck(service('🎮 Игры', SE))).toBe(false)
})

it('checks a silent server soon, but at most once a minute', async () => {
  const { silentRecheckDelay } = await import('./auto-variant')
  const now = 1_000_000
  expect(silentRecheckDelay(0, now)).toBe(2000)
  expect(silentRecheckDelay(now - 10_000, now)).toBe(50_000)
})

it('leaves a service alone when the person changed its server during the check', async () => {
  const { pendingSwitches, stillCurrent } = await import('./auto-variant')
  const SE = '🔷 🇸🇪 Швеция'
  delays.set(SE, 1e6)
  delays.set('🔷 🇸🇪 Швеция (xHTTP)', 60)
  const moves = pendingSwitches([
    service('🎮 Игры', SE),
    service('▶️ YouTube', SE),
  ])
  expect(moves).toHaveLength(2)

  const kept = stillCurrent(moves, [
    service('🎮 Игры', '🔷 🇩🇪 Германия'),
    service('▶️ YouTube', SE),
  ])
  expect(kept.map((move) => move.group.name)).toEqual(['▶️ YouTube'])
})
