import { expect, it, vi } from 'vitest'

import { connectUnlessCancelled, turnOffFor } from './connect-flow'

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
