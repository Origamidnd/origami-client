import { expect, it, vi } from 'vitest'

import { origamiTakeNewSubscription } from '@/services/cmds'
import { showNotice } from '@/services/notice-service'
import { fetchProfilesIntoCache, selectProfile } from '@/services/profiles'

import { planFor, settleLinkSubscription } from './new-subscription'

vi.mock('@/services/cmds', () => ({ origamiTakeNewSubscription: vi.fn() }))
vi.mock('@/services/notice-service', () => ({
  showNotice: { success: vi.fn() },
}))
vi.mock('@/services/profiles', () => ({
  fetchProfilesIntoCache: vi.fn(),
  selectProfile: vi.fn(),
}))

const NOW = Date.UTC(2026, 11, 22, 12, 0, 0)
const MB = 1024 * 1024
const sub = (uid: string, days: number, total = 0, used = 0) =>
  ({
    uid,
    type: 'remote',
    url: `https://sub.origamivpn.pro/${uid}`,
    extra: {
      upload: 0,
      download: used,
      total,
      expire: Math.floor(NOW / 1000) + days * 24 * 3600,
    },
  }) as IProfileItem

const fresh = sub('new', 30)

it('switches by itself when the old one no longer works', () => {
  expect(planFor(sub('old', -2), fresh, 'ok', NOW)).toBe('switch')
  // The Telegram-only days after the end.
  expect(planFor(sub('old', 6, 15 * MB), fresh, 'ok', NOW)).toBe('switch')
  expect(planFor(sub('old', 6), fresh, 'onlyTelegram', NOW)).toBe('switch')
  // Paid, but the traffic is used up.
  expect(planFor(sub('old', 20, 50 * MB, 50 * MB), fresh, 'down', NOW)).toBe(
    'switch',
  )
})

it('never switches to the server of someone else by itself', () => {
  const at = (url: string) => ({ ...fresh, url })
  for (const url of [
    'https://free-vpn.example/new',
    'https://sub.origamivpn.pro.evil.example/new',
    'https://sub.origamivpn.pro@evil.example/new',
    'http://sub.origamivpn.pro/new',
  ])
    expect(planFor(sub('old', -2), at(url), 'ok', NOW)).toBe('ask')
})

it('asks while the old one still works', () => {
  expect(planFor(sub('old', 5), fresh, 'ok', NOW)).toBe('ask')
  // A dead server is not a dead subscription.
  expect(planFor(sub('old', 200), fresh, 'down', NOW)).toBe('ask')
  expect(
    planFor({ uid: 'f', type: 'local' } as IProfileItem, fresh, 'ok', NOW),
  ).toBe('ask')
})

it('leaves things alone when there is nothing to choose', () => {
  expect(planFor(undefined, fresh, 'ok', NOW)).toBe('none')
  expect(planFor(fresh, fresh, 'ok', NOW)).toBe('none')
  expect(planFor(sub('old', 5), undefined, 'ok', NOW)).toBe('none')
  // The new one has ended too.
  expect(planFor(sub('old', -2), sub('new', -1), 'ok', NOW)).toBe('none')
  expect(planFor(sub('old', 5), sub('new', 6, 15 * MB), 'ok', NOW)).toBe('none')
})

it('does not ask about a second copy of the same link', () => {
  const copy = { ...sub('old', 30), uid: 'copy' }
  expect(planFor(sub('old', 30), copy, 'ok', NOW)).toBe('none')
  // Added again after paying: the old copy still has the old date.
  expect(planFor(sub('old', -1), copy, 'ok', NOW)).toBe('switch')
})

it('settles a subscription that came by a link once, even before the window', async () => {
  const take = vi.mocked(origamiTakeNewSubscription)
  const soon = Date.now() / 1000 + 30 * 24 * 3600
  const items = [
    {
      ...sub('old', 0),
      extra: { upload: 0, download: 0, total: 0, expire: 1 },
    },
    {
      ...sub('new', 0),
      extra: { upload: 0, download: 0, total: 0, expire: soon },
    },
  ]
  vi.mocked(fetchProfilesIntoCache).mockResolvedValue({
    current: 'old',
    items,
  } as IProfilesConfig)
  // The window asks when it opens and once more when the message comes: the second time finds nothing.
  take.mockResolvedValueOnce('new').mockResolvedValue(null)
  await settleLinkSubscription()
  await settleLinkSubscription()
  expect(selectProfile).toHaveBeenCalledOnce()
  expect(showNotice.success).not.toHaveBeenCalled()

  // The only subscription: it is already in use, so the usual words are enough.
  take.mockResolvedValueOnce('old')
  await settleLinkSubscription()
  expect(showNotice.success).toHaveBeenCalledOnce()
})
