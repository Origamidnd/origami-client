import { beforeEach, describe, expect, it, vi } from 'vitest'

import { aiNote, isAiOnly, isBrowserScript } from './ai-only'

const system = vi.hoisted(() => ({ name: 'windows' }))
vi.mock('@/utils/get-system', () => ({ default: () => system.name }))

beforeEach(() => {
  system.name = 'windows'
})

describe('isAiOnly', () => {
  it('is off until switched on, and never on macOS', () => {
    expect(isAiOnly(undefined)).toBe(false)
    expect(isAiOnly({})).toBe(false)
    expect(isAiOnly({ origami_ai_only: true })).toBe(true)
    system.name = 'macos'
    expect(isAiOnly({ origami_ai_only: true })).toBe(false)
  })
})

describe('isBrowserScript', () => {
  const url = 'http://127.0.0.1:33331/commands/ai/40001/7897/vpn'

  it('tells Browser mode from the script that only guards AI sites', () => {
    expect(isBrowserScript({ enable: true, url }, 33331, 7897)).toBe(true)
    expect(
      isBrowserScript(
        { enable: true, url: url.replace('vpn', 'direct') },
        33331,
        7897,
      ),
    ).toBe(false)
    expect(isBrowserScript({ enable: false, url }, 33331, 7897)).toBe(false)
    expect(isBrowserScript({ enable: true, url }, 33331, 7898)).toBe(false)
    expect(isBrowserScript(null, 33331, 7897)).toBe(false)
  })
})

describe('aiNote', () => {
  it('says AI sites are closed when they have no way through the VPN', () => {
    expect(aiNote('off')).toBe('through')
    expect(aiNote('noTun')).toBe('through')
    expect(aiNote('down')).toBe('closed')
    expect(aiNote('expired')).toBe('closed')
    expect(aiNote('noServers')).toBe('closed')
    // The core would send them direct, so the door to it is shut.
    expect(aiNote('direct')).toBe('closed')
    expect(aiNote('on')).toBe(null)
    expect(aiNote('noInternet')).toBe(null)
  })

  it('says AI sites are closed when the core cannot pass them with the VPN off', () => {
    expect(aiNote('off', false)).toBe('closed')
    expect(aiNote('noTun', false)).toBe('closed')
    expect(aiNote('on', false)).toBe(null)
  })
})
