import { afterEach, beforeEach, expect, it, vi } from 'vitest'

vi.mock('@/services/cmds', () => ({ origamiGetLinkState: vi.fn() }))

const load = async () => {
  vi.resetModules()
  const link = await import('./link-state')
  const { origamiGetLinkState } = await import('@/services/cmds')
  return { ...link, read: vi.mocked(origamiGetLinkState) }
}

beforeEach(() => {
  vi.useFakeTimers()
})
afterEach(() => {
  vi.useRealTimers()
})

it('does not say the link is fine before the app has answered', async () => {
  const { getLinkState, readLinkState, read } = await load()
  expect(getLinkState()).toBe('unknown')
  read.mockResolvedValue('ok')
  await readLinkState()
  expect(getLinkState()).toBe('ok')
})

it('drops a read that started before an event', async () => {
  const { applyLinkEvent, getLinkState, readLinkState, read } = await load()
  let finish: (value: 'ok') => void = () => {}
  read.mockImplementation(() => new Promise((resolve) => (finish = resolve)))
  const reading = readLinkState()
  applyLinkEvent('down')
  finish('ok')
  await reading
  expect(getLinkState()).toBe('down')
})

it('asks again after a failed read, until an event answers', async () => {
  const { applyLinkEvent, getLinkState, readLinkState, read } = await load()
  read.mockRejectedValueOnce(new Error('busy')).mockResolvedValue('noInternet')
  await readLinkState()
  expect(getLinkState()).toBe('unknown')
  await vi.advanceTimersByTimeAsync(3000)
  expect(getLinkState()).toBe('noInternet')

  read.mockClear()
  read.mockRejectedValue(new Error('busy'))
  await readLinkState()
  applyLinkEvent('ok')
  await vi.advanceTimersByTimeAsync(10_000)
  expect(read).toHaveBeenCalledOnce()
})
