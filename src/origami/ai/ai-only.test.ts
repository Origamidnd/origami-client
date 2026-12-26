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
    expect(aiNote('off', 'through')).toBe('through')
    expect(aiNote('noTun', 'through')).toBe('through')
    expect(aiNote('down', 'through')).toBe('closed')
    expect(aiNote('expired', 'through')).toBe('closed')
    expect(aiNote('noServers', 'closed')).toBe('closed')
    // The core would send them direct, so the door to it is shut.
    expect(aiNote('direct', 'closed')).toBe('closed')
    expect(aiNote('on', 'through')).toBe(null)
    expect(aiNote('noInternet', 'through')).toBe(null)
  })

  it('says AI sites are closed when the core cannot pass them with the VPN off', () => {
    expect(aiNote('off', 'closed')).toBe('closed')
    expect(aiNote('noTun', 'closed')).toBe('closed')
    expect(aiNote('on', 'closed')).toBe(null)
  })

  it('says so when browsers on this desktop never ask for our script', () => {
    for (const state of ['off', 'on', 'down', 'direct'] as const)
      expect(aiNote(state, 'unsupported')).toBe('unsupported')
  })

  it('promises nothing while another program keeps our script out', () => {
    for (const state of ['off', 'on', 'down', 'direct'] as const)
      expect(aiNote(state, 'bypassed')).toBe('bypassed')
  })
})
