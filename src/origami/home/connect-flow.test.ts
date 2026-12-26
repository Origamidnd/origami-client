import { describe, expect, it, vi } from 'vitest'

import { connectUnlessCancelled, switchMode, turnOffFor } from './connect-flow'

it('turns the VPN off again when it was cancelled while connecting', async () => {
  let cancelled = false
  const turnOff = vi.fn(async () => {})
  await connectUnlessCancelled({
    connect: async () => {
      cancelled = true
    },
    cancelled: () => cancelled,
    turnOff,
  })
  expect(turnOff).toHaveBeenCalledOnce()
})

it('stays on without a cancel', async () => {
  const turnOff = vi.fn(async () => {})
  await connectUnlessCancelled({
    connect: async () => {},
    cancelled: () => false,
    turnOff,
  })
  expect(turnOff).not.toHaveBeenCalled()
})

it('switches off what was just asked for without looking at the switches on screen', async () => {
  // The screen still shows them as off: the answer about the connection has not reached it yet.
  const patchVerge = vi.fn(async () => {})
  const toggleSystemProxy = vi.fn(async () => {})
  await turnOffFor('tun', { patchVerge, toggleSystemProxy })
  expect(patchVerge).toHaveBeenCalledWith({ enable_tun_mode: false })
  expect(toggleSystemProxy).not.toHaveBeenCalled()

  await turnOffFor('proxy', { patchVerge, toggleSystemProxy })
  expect(toggleSystemProxy).toHaveBeenCalledWith(false)
  expect(patchVerge).toHaveBeenCalledOnce()
})

describe('switching the way while the VPN is on', () => {
  const flow = (over: Partial<Parameters<typeof switchMode>[0]> = {}) => {
    const log: string[] = []
    const run = () =>
      switchMode({
        next: 'tun',
        active: 'proxy',
        tunReady: true,
        remember: (mode) => log.push(`remember ${mode}`),
        askService: () => log.push('ask for the service'),
        turnOn: async (mode) => void log.push(`on ${mode}`),
        turnOff: async (mode) => void log.push(`off ${mode}`),
        ...over,
      })
    return { log, run }
  }

  it('turns the old way off only after the new one is on', async () => {
    const { log, run } = flow()
    await run()
    expect(log).toEqual(['on tun', 'remember tun', 'off proxy'])
  })

  it('keeps the VPN on and the choice as it was while there is no service', async () => {
    const { log, run } = flow({ tunReady: false })
    await run()
    expect(log).toEqual(['ask for the service'])
  })

  it('keeps both when the new way does not start', async () => {
    const { log, run } = flow({
      turnOn: async () => {
        throw new Error('no adapter')
      },
    })
    await expect(run()).rejects.toThrow('no adapter')
    expect(log).toEqual([])
  })

  it('only remembers the choice while the VPN is off or already goes that way', async () => {
    const off = flow({ active: null, tunReady: false })
    await off.run()
    expect(off.log).toEqual(['remember tun'])
    const same = flow({ active: 'tun' })
    await same.run()
    expect(same.log).toEqual(['remember tun'])
  })
})
