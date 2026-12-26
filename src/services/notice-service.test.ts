import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { getSnapshotNotices, hideNotice, showNotice } from './notice-service'

beforeEach(() => void vi.useFakeTimers())
afterEach(() => {
  getSnapshotNotices().forEach(({ id }) => hideNotice(id))
  vi.useRealTimers()
})

const shown = () => getSnapshotNotices().map(({ id }) => id)

it('keeps a warning that waits to be closed when a small notice comes', () => {
  const warning = showNotice.warning('a.b', { reason: 'x' }, 0)
  const info = showNotice.info('c.d')
  expect(shown()).toEqual([warning, info])
  vi.advanceTimersByTime(60_000)
  expect(shown()).toEqual([warning])
  const error = showNotice.error('e.f')
  expect(shown()).toEqual([warning, error])
})

it('shows the same waiting warning once, and another one next to it', () => {
  showNotice.warning('a.b', { reason: 'x' }, 0)
  const again = showNotice.warning('a.b', { reason: 'y' }, 0)
  const other = showNotice.warning('g.h', { command: 'z' }, 0)
  expect(shown()).toEqual([again, other])
})

it('still shows one passing notice at a time', () => {
  showNotice.info('a.b')
  const last = showNotice.success('c.d')
  expect(shown()).toEqual([last])
})
