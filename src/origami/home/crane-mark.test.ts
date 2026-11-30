import { describe, expect, it } from 'vitest'

import { motionFor } from './crane-motion'

describe('crane motion', () => {
  it('folds once on a real connect, loops while connecting, unfolds on off', () => {
    expect(motionFor('off', 'connecting')).toBe('loop')
    expect(motionFor('connecting', 'on')).toBe('fold')
    expect(motionFor('off', 'on')).toBe('fold')
    expect(motionFor('on', 'off')).toBe('unfold')
    expect(motionFor('down', 'off')).toBe('unfold')
  })

  it('only changes colour between trouble and work', () => {
    expect(motionFor('down', 'on')).toBeNull()
    expect(motionFor('on', 'noInternet')).toBeNull()
    expect(motionFor('on', 'expired')).toBeNull()
  })
})
