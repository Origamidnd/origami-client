import { describe, expect, it } from 'vitest'

import { countryLabel } from './country'

describe('countryLabel', () => {
  it('reads the code from the flag and drops the marks', () => {
    expect(countryLabel('🇫🇮 Финляндия')).toEqual({
      code: 'FI',
      name: 'Финляндия',
    })
    expect(countryLabel('🔷 🇩🇪  Германия')).toEqual({
      code: 'DE',
      name: 'Германия',
    })
    expect(countryLabel('🇫🇮 Финляндия СПБ')).toEqual({
      code: 'FI',
      name: 'Финляндия СПБ',
    })
  })

  it('keeps names without a flag', () => {
    expect(countryLabel('🎮 Игровой')).toEqual({
      code: undefined,
      name: 'Игровой',
    })
    expect(countryLabel('SweetyHake')).toEqual({
      code: undefined,
      name: 'SweetyHake',
    })
  })
})
