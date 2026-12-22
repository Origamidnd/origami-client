import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { patchProfilesConfig } from './cmds'
import { showNotice } from './notice-service'
import { getProfileSwitch, selectProfile } from './profiles'

vi.mock('tauri-plugin-mihomo-api', () => ({
  closeAllConnections: vi.fn().mockResolvedValue(undefined),
}))
vi.mock('./cmds', () => ({
  getProfiles: vi.fn(),
  patchProfilesConfig: vi.fn(),
}))
vi.mock('./mutate', () => ({
  mutate: async (run: () => Promise<unknown>) => ({
    ok: true,
    value: await run(),
  }),
}))
vi.mock('./notice-service', () => ({
  showNotice: { error: vi.fn(), info: vi.fn(), success: vi.fn() },
}))
vi.mock('./query-client', () => ({
  fetchCacheData: vi.fn().mockResolvedValue({ current: 'old' }),
  revalidateQuery: vi.fn().mockResolvedValue(undefined),
  setCacheData: vi.fn(),
}))

const patch = vi.mocked(patchProfilesConfig)

beforeEach(() => {
  vi.useFakeTimers()
  vi.clearAllMocks()
})
afterEach(() => vi.useRealTimers())

it('waits for a busy core when asked to, and then says what it did', async () => {
  patch
    .mockResolvedValueOnce({ status: 'busy' })
    .mockResolvedValueOnce({ status: 'busy' })
    .mockResolvedValue({ status: 'valid' })
  selectProfile('new', false, 'old', {
    waitForCore: true,
    notice: { key: 'said', params: { name: 'New' } },
  })
  await vi.advanceTimersByTimeAsync(5000)
  expect(patch).toHaveBeenCalledTimes(3)
  expect(showNotice.success).toHaveBeenCalledWith('said', { name: 'New' }, 6000)
  expect(showNotice.info).not.toHaveBeenCalled()
  expect(getProfileSwitch()).toBeNull()
})

it('gives up on a core that stays busy and says so', async () => {
  patch.mockResolvedValue({ status: 'busy' })
  selectProfile('new', false, 'old', { waitForCore: true })
  await vi.advanceTimersByTimeAsync(60_000)
  expect(showNotice.info).toHaveBeenCalledOnce()
  expect(getProfileSwitch()).toBeNull()
})

it('a click on another subscription while waiting wins', async () => {
  patch.mockResolvedValueOnce({ status: 'busy' })
  patch.mockResolvedValue({ status: 'valid' })
  selectProfile('new', false, 'old', { waitForCore: true })
  await vi.advanceTimersByTimeAsync(100)
  selectProfile('third', false, 'old')
  await vi.advanceTimersByTimeAsync(5000)
  expect(patch).toHaveBeenLastCalledWith({ current: 'third' })
  expect(patch).toHaveBeenCalledTimes(2)
})

it('a plain switch still reports a busy core at once', async () => {
  patch.mockResolvedValue({ status: 'busy' })
  selectProfile('new', false, 'old')
  await vi.advanceTimersByTimeAsync(100)
  expect(patch).toHaveBeenCalledOnce()
  expect(showNotice.info).toHaveBeenCalledOnce()
})
