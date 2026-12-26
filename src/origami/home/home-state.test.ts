import { describe, expect, it } from 'vitest'

import { bandTone, checkIsOutdated, craneState, homeState } from './home-state'

const base = {
  connected: false,
  wanted: false,
  pending: null,
  link: 'ok',
  expired: false,
  direct: false,
  tunGrace: false,
  noTraffic: false,
  ended: false,
} as const

describe('homeState', () => {
  it('follows the request while the core works on it', () => {
    expect(homeState({ ...base, pending: 'on' })).toBe('connecting')
    // The proxy can report "on" before the request returns: still connecting, not disconnecting.
    expect(homeState({ ...base, connected: true, pending: 'on' })).toBe(
      'connecting',
    )
    expect(homeState({ ...base, connected: true, pending: 'off' })).toBe(
      'disconnecting',
    )
  })

  it('puts an ended subscription before link trouble', () => {
    expect(
      homeState({ ...base, connected: true, expired: true, link: 'down' }),
    ).toBe('expired')
    expect(homeState({ ...base, expired: true })).toBe('expired')
  })

  it('reads the link watch while connected', () => {
    expect(homeState({ ...base, connected: true })).toBe('on')
    expect(homeState({ ...base, connected: true, link: 'down' })).toBe('down')
    expect(homeState({ ...base, connected: true, link: 'noInternet' })).toBe(
      'noInternet',
    )
    expect(homeState({ ...base, connected: true, link: 'conflict' })).toBe(
      'conflict',
    )
    expect(homeState({ ...base, link: 'down' })).toBe('off')
  })

  it('says that another user has the VPN, though the proxy went away with the core', () => {
    const taken = { ...base, wanted: true, link: 'taken' } as const
    expect(homeState(taken)).toBe('taken')
    expect(homeState({ ...taken, connected: true })).toBe('taken')
    expect(homeState({ ...taken, wanted: false })).toBe('off')
    expect(homeState({ ...taken, pending: 'on' })).toBe('connecting')
    expect(bandTone('taken')).toBe('danger')
  })

  it('never says "Protected" while the computer goes past the VPN', () => {
    // The core has no network adapter: its servers answer, the traffic goes directly.
    expect(homeState({ ...base, connected: true, link: 'noTun' })).toBe('noTun')
    // Direct mode of the core: the link is fine, nothing uses it.
    expect(homeState({ ...base, connected: true, direct: true })).toBe('direct')
    expect(
      homeState({ ...base, connected: true, direct: true, link: 'down' }),
    ).toBe('direct')
    expect(
      homeState({ ...base, connected: true, direct: true, link: 'noInternet' }),
    ).toBe('noInternet')
    expect(homeState({ ...base, direct: true })).toBe('off')
    // The subscription could not be read: the core has no server to send anything to.
    const noServers = { ...base, connected: true, link: 'noServers' } as const
    expect(homeState(noServers)).toBe('noServers')
    expect(homeState({ ...noServers, direct: true })).toBe('noServers')
    expect(homeState({ ...noServers, connected: false })).toBe('off')
  })

  it('gives a missing adapter a moment before calling it trouble', () => {
    const waiting = { ...base, connected: true, link: 'noTun' } as const
    expect(homeState({ ...waiting, tunGrace: true })).toBe('connecting')
    expect(homeState({ ...waiting, link: 'ok', tunGrace: true })).toBe('on')
  })

  it('says it when only Telegram passes', () => {
    const telegram = {
      ...base,
      connected: true,
      link: 'onlyTelegram',
    } as const
    expect(homeState({ ...telegram, ended: true })).toBe('onlyTelegram')
    // Paid for long: the server is the trouble, and it is not "Protected" either.
    expect(homeState(telegram)).toBe('partial')
    expect(bandTone('partial')).toBe('danger')
  })

  it('does not call it protected before the link is known', () => {
    const unknown = { ...base, connected: true, link: 'unknown' } as const
    expect(homeState(unknown)).toBe('checking')
    expect(homeState({ ...unknown, link: 'checking' })).toBe('checking')
    expect(homeState({ ...unknown, connected: false })).toBe('off')
    expect(homeState({ ...unknown, direct: true })).toBe('direct')
    expect(bandTone('checking')).toBe('neutral')
  })
})

describe('used up traffic', () => {
  const spent = { ...base, connected: true, noTraffic: true } as const

  it('is the reason when nothing passes', () => {
    expect(homeState({ ...spent, link: 'down' })).toBe('noTraffic')
    expect(homeState({ ...spent, expired: true, link: 'down' })).toBe('expired')
  })

  it('is not mentioned while the VPN works or is off', () => {
    expect(homeState({ ...spent, link: 'ok' })).toBe('on')
    expect(homeState({ ...spent, link: 'noInternet' })).toBe('noInternet')
    expect(homeState({ ...spent, connected: false })).toBe('off')
  })
})

describe('state looks', () => {
  it('maps to the band and the crane', () => {
    expect(bandTone('on')).toBe('ok')
    expect(bandTone('noInternet')).toBe('warn')
    expect(bandTone('expired')).toBe('danger')
    expect(bandTone('connecting')).toBe('neutral')
    expect(craneState('conflict')).toBe('down')
    expect(craneState('disconnecting')).toBe('off')
    expect(bandTone('noTun')).toBe('danger')
    expect(bandTone('direct')).toBe('danger')
    expect(craneState('noTun')).toBe('down')
    expect(bandTone('noServers')).toBe('danger')
    expect(craneState('direct')).toBe('down')
    expect(craneState('onlyTelegram')).toBe('expired')
  })
})

describe('site check on screen', () => {
  const on = { state: 'on', link: 'ok' } as const
  const ended = { state: 'expired', link: 'ok' } as const

  it('is outdated once the subscription ends', () => {
    expect(checkIsOutdated(on, ended)).toBe(true)
    expect(
      checkIsOutdated(on, { state: 'onlyTelegram', link: 'onlyTelegram' }),
    ).toBe(true)
  })

  it('is outdated when the servers close a little after the date', () => {
    expect(checkIsOutdated(ended, { state: 'expired', link: 'down' })).toBe(
      true,
    )
    expect(checkIsOutdated(ended, ended)).toBe(false)
  })

  it('is outdated once the server lets only Telegram through', () => {
    const partial = { state: 'partial', link: 'onlyTelegram' } as const
    expect(checkIsOutdated(on, partial)).toBe(true)
    expect(checkIsOutdated(partial, partial)).toBe(false)
  })

  it('leaves the first look at the link to the check of a new connection', () => {
    const checking = { state: 'checking', link: 'unknown' } as const
    expect(checkIsOutdated(checking, on)).toBe(false)
    expect(checkIsOutdated(checking, ended)).toBe(false)
  })

  it('is outdated after a renewal and after direct mode', () => {
    expect(checkIsOutdated(ended, on)).toBe(true)
    expect(checkIsOutdated({ state: 'direct', link: 'ok' }, on)).toBe(true)
    expect(checkIsOutdated(on, on)).toBe(false)
  })

  it('leaves connecting to the check that follows it', () => {
    expect(checkIsOutdated({ state: 'connecting', link: 'ok' }, ended)).toBe(
      false,
    )
    expect(checkIsOutdated({ state: 'connecting', link: 'ok' }, on)).toBe(false)
  })
})
