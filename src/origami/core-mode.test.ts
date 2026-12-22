import { expect, it } from 'vitest'

import { needsRuleMode } from './core-mode'

it('goes back to rule mode when the simple screens take over', () => {
  expect(needsRuleMode('direct')).toBe(true)
  expect(needsRuleMode('Global')).toBe(true)
  expect(needsRuleMode('rule')).toBe(false)
})

it('goes back to rule mode when the mode is not read yet', () => {
  // Skipping it left Direct on for good: the switch for it is hidden outside expert mode.
  expect(needsRuleMode(undefined)).toBe(true)
})
