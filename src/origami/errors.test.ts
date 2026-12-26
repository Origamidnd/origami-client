import { describe, expect, it } from 'vitest'

import { explainSubscriptionError, updateFailures } from './errors'

describe('explainSubscriptionError', () => {
  it.each([
    [
      'failed to fetch remote profile with status 404 Not Found',
      'origami.errors.notFound',
    ],
    [
      {
        code: 'PROFILE_IMPORT_FAILED',
        detail: 'failed to fetch remote profile with status 403 Forbidden',
      },
      'origami.errors.forbidden',
    ],
    [
      'failed to fetch remote profile with status 429 Too Many Requests',
      'origami.errors.tooMany',
    ],
    [
      'failed to fetch remote profile with status 502 Bad Gateway',
      'origami.errors.server',
    ],
    ['the remote profile data is invalid yaml', 'origami.errors.badFormat'],
    ['subscription device limit reached', 'origami.errors.deviceLimit'],
    [
      {
        code: 'PROFILE_UPDATE_FAILED',
        detail:
          'subscription rejected, the previous one is kept: proxy group [0] not found',
      },
      'origami.notices.profileKept',
    ],
    [
      '导入订阅失败: failed to fetch remote profile with status 404 Not Found',
      'origami.errors.notFound',
    ],
    [
      {
        code: 'PROFILE_IMPORT_FAILED',
        detail: '导入订阅失败: subscription device limit reached',
      },
      'origami.errors.deviceLimit',
    ],
    ['subscription refused this device', 'origami.errors.deviceRefused'],
    [
      'failed to fetch remote profile: error sending request: operation timed out',
      'origami.errors.network',
    ],
  ])('%s', (error, key) => {
    expect(explainSubscriptionError(error)).toBe(key)
  })

  it('leaves unknown and TLS errors to the stock message', () => {
    expect(explainSubscriptionError('something odd')).toBeNull()
    expect(
      explainSubscriptionError(
        'Subscription server uses legacy TLS; TLS 1.0/1.1 is insecure, connection refused',
      ),
    ).toBeNull()
  })
})

describe('updateFailures', () => {
  it('names each reason once, with the subscriptions it is about', () => {
    expect(
      updateFailures([
        { name: 'Home', error: 'subscription device limit reached' },
        { name: 'Work', error: 'operation timed out' },
        { name: 'Old', error: 'subscription device limit reached' },
      ]),
    ).toEqual([
      { names: ['Home', 'Old'], reason: 'origami.errors.deviceLimit' },
      { names: ['Work'], reason: 'origami.errors.network' },
    ])
  })

  it('keeps an unknown error as it is', () => {
    expect(updateFailures([{ name: 'Home', error: 'odd thing' }])).toEqual([
      { names: ['Home'], reason: null, detail: 'odd thing' },
    ])
  })
})
