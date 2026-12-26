import { expect, it, vi } from 'vitest'

import { handleNoticeMessage } from './notice-handlers'
import { showNotice } from './notice-service'

vi.mock('@tauri-apps/api/window', () => ({ getCurrentWindow: vi.fn() }))
vi.mock('@/services/cmds', () => ({}))
vi.mock('@/services/service-request', () => ({ requestService: vi.fn() }))
vi.mock('@/origami/clock-skew', () => ({ applyClockNotice: vi.fn() }))
vi.mock('@/origami/core-trouble/store', () => ({ reportCoreTrouble: vi.fn() }))
vi.mock('@/origami/subscription/foreign-link', () => ({
  askAboutForeignLink: vi.fn(),
}))
vi.mock('@/origami/subscription/new-subscription', () => ({
  settleLinkSubscription: vi.fn(),
}))
vi.mock('@/services/notice-service', () => ({
  hideNotice: vi.fn(),
  showNotice: { error: vi.fn(), success: vi.fn() },
}))

it('leaves a failed update by hand to the screen that asked for it', () => {
  // The command fails as well, and the screen says why in plain words.
  handleNoticeMessage(
    'update_failed_even_with_clash',
    'My VPN - error sending request',
    vi.fn(),
  )
  expect(showNotice.error).not.toHaveBeenCalled()
})
