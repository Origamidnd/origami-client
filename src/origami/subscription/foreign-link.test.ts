import { expect, it, vi } from 'vitest'

import {
  origamiAnswerForeignLink,
  origamiGetForeignLink,
} from '@/services/cmds'

import { answerForeignLink, askAboutForeignLink } from './foreign-link'

vi.mock('@/services/cmds', () => ({
  origamiAnswerForeignLink: vi.fn(),
  origamiGetForeignLink: vi.fn(),
}))

it('answers once, and about the server that was on screen', async () => {
  vi.mocked(origamiGetForeignLink).mockResolvedValueOnce('free-vpn.example')
  await askAboutForeignLink()
  expect(origamiAnswerForeignLink).not.toHaveBeenCalled()
  await answerForeignLink(true)
  await answerForeignLink(true)
  expect(origamiAnswerForeignLink).toHaveBeenCalledExactlyOnceWith(
    'free-vpn.example',
    true,
  )
})
