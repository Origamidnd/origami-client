import { expect, it } from 'vitest'

import { tryFix } from './fix'

const run = (mode: string, vpnOn = true) => ({
  running: async () => mode !== 'NotRunning',
  vpnOn: () => vpnOn,
})

it('calls it fixed only when the core runs', async () => {
  expect(await tryFix(async () => {}, run('Service'))).toBe('fixed')
  expect(await tryFix(async () => {}, run('NotRunning'))).toBe('notFixed')
})

it('does not say the VPN works while it is switched off', async () => {
  expect(await tryFix(async () => {}, run('Service', false))).toBe('fixedOff')
})

it('asks about the core after the fix, not before', async () => {
  let works = false
  const outcome = tryFix(
    async () => {
      works = true
    },
    { running: async () => works, vpnOn: () => true },
  )
  expect(await outcome).toBe('fixed')
})
