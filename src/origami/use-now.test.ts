import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const START = Date.UTC(2026, 11, 22, 12, 0, 0)
const MIN = 60 * 1000

const page = new EventTarget()
beforeEach(() => {
  vi.resetModules()
  vi.useFakeTimers({ now: START })
  vi.stubGlobal('document', page)
  vi.stubGlobal('window', globalThis)
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

it('moves on while the window stays open', async () => {
  const { clock } = await import('./use-now')
  const seen = vi.fn()
  const stop = clock.subscribe(seen)
  expect(clock.now()).toBe(START)
  vi.advanceTimersByTime(MIN)
  expect(clock.now()).toBe(START + MIN)
  expect(seen).toHaveBeenCalledOnce()
  stop()
  vi.advanceTimersByTime(5 * MIN)
  expect(seen).toHaveBeenCalledOnce()
})

it('is right at once when the window is shown again', async () => {
  const { clock } = await import('./use-now')
  const stop = clock.subscribe(() => {})
  // Timers of a hidden window stand still.
  vi.setSystemTime(START + 60 * MIN)
  page.dispatchEvent(new Event('visibilitychange'))
  expect(clock.now()).toBe(START + 60 * MIN)
  stop()
})

it('starts with the present time after a pause without readers', async () => {
  const { clock } = await import('./use-now')
  clock.subscribe(() => {})()
  vi.setSystemTime(START + 60 * MIN)
  const stop = clock.subscribe(() => {})
  expect(clock.now()).toBe(START + 60 * MIN)
  stop()
})
