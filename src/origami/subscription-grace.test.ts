import { describe, expect, it } from 'vitest'

import { inGrace, outOfTraffic } from './subscription-status'

const NOW = Date.UTC(2026, 11, 22, 12, 0, 0)
const MB = 1024 * 1024
const OURS = 'https://sub.origamivpn.pro/x'
const item = (days: number | undefined, total = 0, used = 0, url = OURS) =>
  ({
    url,
    extra: {
      upload: 0,
      download: used,
      total,
      expire:
        days === undefined
          ? undefined
          : Math.floor(NOW / 1000) + days * 24 * 3600,
    },
  }) as IProfileItem

it('takes "only Telegram passes" for an ended subscription only near its end', () => {
  // After the end the panel moves the date a week ahead.
  expect(inGrace('onlyTelegram', item(7), NOW)).toBe(true)
  expect(inGrace('onlyTelegram', item(2), NOW)).toBe(true)
  // Paid for months: trouble on the way, not a reason to ask for money.
  expect(inGrace('onlyTelegram', item(200), NOW)).toBe(false)
  expect(inGrace('onlyTelegram', item(undefined), NOW)).toBe(false)
  expect(inGrace('onlyTelegram', undefined, NOW)).toBe(false)
  expect(inGrace('ok', item(2), NOW)).toBe(false)
})

it('knows the Telegram days by their few megabytes, whatever passes', () => {
  expect(inGrace('down', item(6, 15 * MB), NOW)).toBe(true)
  expect(inGrace('ok', item(6, 15 * MB), NOW)).toBe(true)
  // A paid plan or a trial is counted in gigabytes.
  expect(inGrace('down', item(6, 1024 * MB), NOW)).toBe(false)
  // Another provider may sell megabytes.
  expect(
    inGrace('down', item(6, 15 * MB, 0, 'https://example.com/s'), NOW),
  ).toBe(false)
})

describe('traffic', () => {
  it('is over when the limit is used up', () => {
    expect(outOfTraffic(item(6, 15 * MB, 15 * MB))).toBe(true)
    expect(outOfTraffic(item(6, 15 * MB, 14 * MB))).toBe(false)
  })

  it('is never over without a limit', () => {
    expect(outOfTraffic(item(6, 0, 900 * MB))).toBe(false)
    expect(outOfTraffic(undefined)).toBe(false)
  })
})
