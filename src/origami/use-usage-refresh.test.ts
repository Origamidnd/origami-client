import { expect, it, vi } from 'vitest'

import {
  awaitsPayment,
  mayBeOutOfTraffic,
  usageIsDue,
} from './use-usage-refresh'

vi.mock('@/hooks/use-profiles', () => ({ useProfiles: vi.fn() }))
vi.mock('@/hooks/use-visibility', () => ({ useVisibility: vi.fn() }))
vi.mock('@/providers/app-data-context', () => ({ useAppRefreshers: vi.fn() }))
vi.mock('@/services/cmds', () => ({ origamiRefreshUsage: vi.fn() }))

const NOW = Date.UTC(2026, 10, 5, 12, 0, 0)
const MIN = 60 * 1000
const seconds = (ms: number) => Math.floor(ms / 1000)

it('asks when nothing was asked yet and the update is old', () => {
  expect(usageIsDue(0, seconds(NOW - 120 * MIN), NOW)).toBe(true)
  expect(usageIsDue(0, undefined, NOW)).toBe(true)
})

it('stays quiet for half an hour after asking', () => {
  expect(usageIsDue(NOW - 29 * MIN, seconds(NOW - 120 * MIN), NOW)).toBe(false)
  expect(usageIsDue(NOW - 31 * MIN, seconds(NOW - 120 * MIN), NOW)).toBe(true)
})

it('stays quiet right after a full update: it brought the same numbers', () => {
  expect(usageIsDue(0, seconds(NOW - 5 * MIN), NOW)).toBe(false)
})

it('looks for a payment every minute or two near the end and after it', () => {
  const day = 24 * 60 * MIN
  const old = seconds(NOW - 600 * MIN)
  const ended = seconds(NOW - day)
  expect(usageIsDue(NOW - 3 * MIN, old, NOW, ended)).toBe(true)
  expect(usageIsDue(NOW - 1 * MIN, old, NOW, ended)).toBe(false)
  // The Telegram-only days after the end move the date a week ahead.
  expect(usageIsDue(NOW - 3 * MIN, old, NOW, seconds(NOW + 6 * day))).toBe(true)
  expect(usageIsDue(NOW - 3 * MIN, old, NOW, seconds(NOW + 60 * day))).toBe(
    false,
  )
})

it('waits for a payment after the end and through the Telegram-only week', () => {
  const day = 24 * 60 * MIN
  const at = (days: number) =>
    ({ extra: { expire: seconds(NOW + days * day) } }) as IProfileItem
  expect(awaitsPayment(at(-1), 'ok', NOW)).toBe(true)
  expect(awaitsPayment(at(6), 'onlyTelegram', NOW)).toBe(true)
  expect(awaitsPayment(at(6), 'ok', NOW)).toBe(false)
  expect(awaitsPayment(at(200), 'onlyTelegram', NOW)).toBe(false)
  expect(awaitsPayment(undefined, 'onlyTelegram', NOW)).toBe(false)
})

it('asks soon when the VPN went silent and the traffic may have run out', () => {
  const limited = { extra: { total: 15 } } as IProfileItem
  const unlimited = { extra: { total: 0 } } as IProfileItem
  expect(mayBeOutOfTraffic(limited, 'down')).toBe(true)
  expect(mayBeOutOfTraffic(limited, 'ok')).toBe(false)
  // Without a limit it is the server: a mass outage must not become a flood of questions.
  expect(mayBeOutOfTraffic(unlimited, 'down')).toBe(false)

  const old = seconds(NOW - 600 * MIN)
  expect(usageIsDue(NOW - 1 * MIN, old, NOW, undefined, true)).toBe(true)
  expect(usageIsDue(NOW - MIN / 2, old, NOW, undefined, true)).toBe(false)
})
