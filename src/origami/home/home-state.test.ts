import { describe, expect, it } from 'vitest'

import { bandTone, craneState, homeState } from './home-state'

const base = {
  connected: false,
  pending: null,
  link: 'ok',
  expired: false,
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
})

describe('state looks', () => {
  it('maps to the band and the crane', () => {
    expect(bandTone('on')).toBe('ok')
    expect(bandTone('noInternet')).toBe('warn')
    expect(bandTone('expired')).toBe('danger')
    expect(bandTone('connecting')).toBe('neutral')
    expect(craneState('conflict')).toBe('down')
    expect(craneState('disconnecting')).toBe('off')
  })
})
