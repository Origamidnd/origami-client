import { expect, it } from 'vitest'

import { inGrace } from './subscription-status'

const NOW = Date.UTC(2026, 11, 22, 12, 0, 0)
const inDays = (days: number) => Math.floor(NOW / 1000) + days * 24 * 3600

it('takes "only Telegram passes" for an ended subscription only near its end', () => {
  // After the end the panel moves the date a week ahead.
  expect(inGrace('onlyTelegram', inDays(7), NOW)).toBe(true)
  expect(inGrace('onlyTelegram', inDays(2), NOW)).toBe(true)
  // Paid for months: trouble on the way, not a reason to ask for money.
  expect(inGrace('onlyTelegram', inDays(200), NOW)).toBe(false)
  expect(inGrace('onlyTelegram', undefined, NOW)).toBe(false)
  expect(inGrace('ok', inDays(2), NOW)).toBe(false)
})
