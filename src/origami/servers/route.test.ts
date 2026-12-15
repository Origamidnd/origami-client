import { describe, expect, it } from 'vitest'

import type { ProxyViewV1 } from '@/types/proxy-view'

import { hasCountryChoice } from './route'
import { buildServices } from './services'

const AUTO = '🎲 Авто-выбор (Лучший пинг)'
const DIRECT = '🔓 БЕЗ ПРОКСИ (Прямое соединение)'
const SWEDEN = [
  '🔷 🇸🇪 Швеция',
  '🔷 🇸🇪 Швеция (Hysteria2)',
  '🔷 🇸🇪 Швеция (xHTTP)',
  '🛠 🇸🇪 Швеция (Admin, напрямую)',
]
const FINLAND = '🔷 🇫🇮 Финляндия'

const choiceOf = (members: string[]) => {
  const group = (name: string, type: string, names: string[]) => ({
    name,
    type,
    now: names[0],
    fixed: null,
    hidden: false,
    history: [],
    members: names.map((member) =>
      member === AUTO
        ? { kind: 'group', name: member }
        : { kind: 'node', name: member, recordId: member },
    ),
  })
  const nodes = [DIRECT, FINLAND, ...SWEDEN]
  const view = {
    groups: [group(AUTO, 'URLTest', SWEDEN), group('G', 'Selector', members)],
    records: Object.fromEntries(
      nodes.map((name) => [
        name,
        {
          recordId: name,
          name,
          type: name === DIRECT ? 'Direct' : 'Vless',
          history: [],
        },
      ]),
    ),
  } as unknown as ProxyViewV1
  return hasCountryChoice(buildServices(view)[0])
}

describe('hasCountryChoice', () => {
  it('is false for a group tied to one country, whatever its variants', () => {
    expect(choiceOf(SWEDEN)).toBe(false)
    expect(choiceOf([SWEDEN[0]])).toBe(false)
  })

  it('is true when another country, Auto or Direct can be picked', () => {
    expect(choiceOf([...SWEDEN, FINLAND])).toBe(true)
    expect(choiceOf([AUTO, ...SWEDEN])).toBe(true)
    expect(choiceOf([DIRECT, ...SWEDEN])).toBe(true)
  })
})
