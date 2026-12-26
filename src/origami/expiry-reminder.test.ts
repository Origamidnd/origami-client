import { beforeEach, describe, expect, it, vi } from 'vitest'

import { type Reminder, remindOnce, reminderFor } from './expiry-reminder'

const NOW = Date.UTC(2026, 11, 26, 12, 0, 0)
const MB = 1024 * 1024
const item = (days: number, total = 0) =>
  ({
    uid: 'R1',
    url: 'https://sub.origamivpn.pro/x',
    extra: {
      upload: 0,
      download: 0,
      total,
      expire: Math.floor(NOW / 1000) + days * 24 * 3600,
    },
  }) as IProfileItem

describe('reminderFor', () => {
  it('follows the days of a paid subscription', () => {
    expect(reminderFor(item(30), 'ok', NOW, null)).toBeNull()
    expect(reminderFor(item(3), 'ok', NOW, null)).toBe('soon')
    expect(reminderFor(item(1), 'ok', NOW, null)).toBe('lastDay')
    expect(reminderFor(item(-1), 'ok', NOW, null)).toBe('expired')
  })

  it('does not say "ends in 3 days" while only Telegram is left', () => {
    expect(reminderFor(item(3, 15 * MB), 'ok', NOW, null)).toBe('onlyTelegram')
    expect(reminderFor(item(3), 'onlyTelegram', NOW, null)).toBe('onlyTelegram')
    expect(reminderFor(item(-1, 15 * MB), 'down', NOW, null)).toBe('expired')
  })

  it('does not count days by a clock that is ahead', () => {
    expect(reminderFor(item(-5), 'ok', NOW, 'ahead')).toBeNull()
    expect(reminderFor(item(2), 'ok', NOW, 'ahead')).toBeNull()
    expect(reminderFor(item(-5), 'ok', NOW, 'behind')).toBe('expired')
  })

  it('waits until it is known what passes', () => {
    expect(reminderFor(item(2), 'unknown', NOW, null)).toBeNull()
    expect(reminderFor(item(2), 'checking', NOW, null)).toBeNull()
    expect(reminderFor(item(-1), 'unknown', NOW, null)).toBe('expired')
  })
})

describe('remindOnce', () => {
  let sent: string[]
  let shown: Reminder[]
  const run = (
    stored: IProfileItem,
    refresh: () => Promise<IProfileItem | undefined>,
  ) =>
    remindOnce({
      item: stored,
      stageOf: (it) => reminderFor(it, 'ok', NOW, null),
      refresh,
      readSent: () => sent,
      markSent: (keys) => sent.push(...keys),
      show: (_, stage) => shown.push(stage),
    })

  beforeEach(() => {
    sent = []
    shown = []
  })

  it('reminds by the fresh date, not by the one on disk', async () => {
    await run(item(-1), async () => item(30))
    expect(shown).toEqual([])
    await run(item(-1), async () => item(-1))
    expect(shown).toEqual(['expired'])
  })

  it('puts the reminder off while the date cannot be asked', async () => {
    await run(item(-1), async () => undefined)
    expect(shown).toEqual([])
    expect(sent).toEqual([])
  })

  it('reminds once, and asks the server only when there is something to say', async () => {
    const refresh = vi.fn(async () => item(3))
    await run(item(3), refresh)
    await run(item(3), refresh)
    await run(item(30), refresh)
    expect(shown).toEqual(['soon'])
    expect(refresh).toHaveBeenCalledOnce()
  })

  it('says that the subscription has ended once for the Telegram days', async () => {
    await run(item(3, 15 * MB), async () => item(3, 15 * MB))
    expect(shown).toEqual(['onlyTelegram'])
    const over = { ...item(3, 15 * MB) }
    await remindOnce({
      item: over,
      stageOf: () => 'expired',
      refresh: async () => over,
      readSent: () => sent,
      markSent: (keys) => sent.push(...keys),
      show: (_, stage) => shown.push(stage),
    })
    expect(shown).toEqual(['onlyTelegram'])
  })
})
