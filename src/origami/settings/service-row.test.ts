import { beforeEach, expect, it, vi } from 'vitest'

import { reinstallService, restartCore } from '@/services/cmds'

import { reinstallAndRestart, serviceRow } from './service-row'

vi.mock('@/services/cmds', () => ({
  reinstallService: vi.fn(),
  restartCore: vi.fn(),
}))
vi.mock('@/services/mutate', () => ({
  mutate: async (run: () => Promise<unknown>) => ({
    ok: true,
    value: await run(),
  }),
}))

const row = (service: string, usable = false, opInFlight = false) =>
  serviceRow({ service, serviceUsable: usable, opInFlight } as never)

it('names each trouble of the service in its own words', () => {
  expect(row('ready', true)).toBe('ok')
  expect(row('notInstalled')).toBe('missing')
  expect(row('versionMismatch')).toBe('outdated')
  expect(row('unavailable')).toBe('silent')
})

it('does not call a service missing while its state is not known', () => {
  expect(row('unknown')).toBe('checking')
  expect(row('ready', false, true)).toBe('checking')
  expect(row('notInstalled', false, true)).toBe('checking')
})

beforeEach(() => {
  vi.mocked(reinstallService).mockResolvedValue({ status: 'installed' })
  vi.mocked(restartCore).mockReset()
})

it('calls the service reinstalled only after the VPN restarted', async () => {
  vi.mocked(restartCore).mockResolvedValue(undefined as never)
  expect(await reinstallAndRestart()).toEqual({ status: 'done' })

  vi.mocked(restartCore).mockRejectedValue(new Error('no start'))
  await expect(reinstallAndRestart()).rejects.toThrow('no start')
})

it('says why the VPN runs without the service, and does not restart it', async () => {
  vi.mocked(reinstallService).mockResolvedValue({
    status: 'sidecar',
    reason: 'refused',
  })
  expect(await reinstallAndRestart()).toEqual({
    status: 'sidecar',
    reason: 'refused',
  })
  expect(restartCore).not.toHaveBeenCalled()
})
