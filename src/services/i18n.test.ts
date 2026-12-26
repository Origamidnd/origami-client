import { describe, expect, it } from 'vitest'

import { resolveLanguage } from './i18n'

describe('resolveLanguage', () => {
  it.each([
    ['ru-RU', 'ru'],
    ['en-GB', 'en'],
    ['zh-CN', 'zh'],
    ['zh-Hant-TW', 'zhtw'],
    ['ja-JP', 'jp'],
  ])('%s has its own texts', (language, expected) => {
    expect(resolveLanguage(language)).toBe(expected)
  })

  it.each([
    'uk-UA',
    'be',
    'kk-KZ',
    'ky',
    'uz-Latn-UZ',
    'tg',
    'hy-AM',
    'az',
    'ka-GE',
    'tk',
  ])('%s reads Russian', (language) => {
    expect(resolveLanguage(language)).toBe('ru')
  })

  it.each(['fr-FR', 'sr-Latn-RS', 'C', '', undefined])(
    '%s falls back to English',
    (language) => {
      expect(resolveLanguage(language)).toBe('en')
    },
  )
})
