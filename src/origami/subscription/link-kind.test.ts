import { expect, it } from 'vitest'

import { linkKind } from './link-kind'

it('tells a link to the bot from a subscription link', () => {
  expect(linkKind('https://sub.origamivpn.pro/abc')).toBe('subscription')
  expect(linkKind('  https://example.com/sub  ')).toBe('subscription')
  expect(linkKind('https://t.me/some_bot?start=1')).toBe('bot')
  expect(linkKind('t.me/some_bot')).toBe('bot')
  expect(linkKind('https://telegram.me/some_bot')).toBe('bot')
  expect(linkKind('tg://resolve?domain=some_bot')).toBe('bot')
})

it('takes nothing else for a link', () => {
  expect(linkKind('')).toBeNull()
  expect(linkKind('hello')).toBeNull()
  expect(linkKind('https://sub.example.com/a b')).toBeNull()
})
