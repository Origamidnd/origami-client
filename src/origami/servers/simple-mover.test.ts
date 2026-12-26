import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import type { SimpleMove } from './simple'
import { createMover } from './simple-mover'

beforeEach(() => void vi.useFakeTimers())
afterEach(() => void vi.useRealTimers())

const move = (group: string, to: string): SimpleMove => ({
  group,
  to,
  fixed: null,
})

/** Groups of a core that may refuse a switch; `want` is the server everything should be on. */
const core = (refuse: () => boolean = () => false) => {
  const state = {
    want: 'Финляндия',
    now: { YouTube: 'Авто', Игры: 'Авто' } as Record<string, string>,
    failed: [] as string[][],
    onApply: undefined as (() => void) | undefined,
    applied: [] as string[],
  }
  const mover = createMover({
    choice: () => state.want,
    plan: () =>
      Object.entries(state.now)
        .filter(([, now]) => now !== state.want)
        .map(([group]) => move(group, state.want)),
    apply: async (item) => {
      state.applied.push(`${item.group}>${item.to}`)
      state.onApply?.()
      if (item.group === 'YouTube' && refuse()) return false
      state.now[item.group] = item.to
      return true
    },
    refresh: async () => {},
    failed: (moves) => state.failed.push(moves.map((item) => item.group)),
  })
  return { state, mover }
}

it('takes up a choice made while the groups were still moving', async () => {
  const { state, mover } = core()
  state.onApply = () => {
    state.onApply = undefined
    state.want = 'Швеция'
    // The window asks again at once, while the first run is not over.
    void mover.wake()
  }
  await mover.wake()
  expect(state.now).toEqual({ YouTube: 'Швеция', Игры: 'Швеция' })
  // Nothing goes to the country that is not wanted any more.
  expect(state.applied).toEqual([
    'YouTube>Финляндия',
    'YouTube>Швеция',
    'Игры>Швеция',
  ])
})

it('tries a refused group again by itself, without waiting for new data', async () => {
  let refusals = 1
  const { state, mover } = core(() => refusals-- > 0)
  await mover.wake()
  expect(state.now).toEqual({ YouTube: 'Авто', Игры: 'Финляндия' })
  await vi.advanceTimersByTimeAsync(31_000)
  expect(state.now.YouTube).toBe('Финляндия')
  expect(state.failed).toEqual([])
})

it('says it once when the second try is refused too', async () => {
  const { state, mover } = core(() => true)
  await mover.wake()
  expect(state.failed).toEqual([])
  await vi.advanceTimersByTimeAsync(31_000)
  expect(state.failed).toEqual([['YouTube']])
  await vi.advanceTimersByTimeAsync(120_000)
  expect(state.failed).toHaveLength(1)
})

it('does not try the same switch over and over at once', async () => {
  const { state, mover } = core(() => true)
  await mover.wake()
  await mover.wake()
  await mover.wake()
  expect(state.applied.filter((item) => item.startsWith('YouTube'))).toEqual([
    'YouTube>Финляндия',
  ])
})

it('goes back to a country picked a moment ago', async () => {
  const { state, mover } = core()
  await mover.wake()
  state.want = 'Швеция'
  await mover.wake()
  state.want = 'Финляндия'
  await mover.wake()
  expect(state.now).toEqual({ YouTube: 'Финляндия', Игры: 'Финляндия' })
})

it('stops with the window', async () => {
  const { state, mover } = core(() => true)
  await mover.wake()
  const before = state.applied.length
  mover.stop()
  await vi.advanceTimersByTimeAsync(120_000)
  expect(state.applied).toHaveLength(before)
})
