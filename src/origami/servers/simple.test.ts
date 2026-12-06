import { describe, expect, it } from 'vitest'

import type { ProxyViewV1 } from '@/types/proxy-view'

import {
  initialSimple,
  simpleCountries,
  simpleMoves,
  splitServices,
  vpnAgree,
} from './simple'

const AUTO = '🎲 Авто-выбор (Лучший пинг)'
const DIRECT = '🔓 БЕЗ ПРОКСИ (Прямое соединение)'
const SERVERS = [
  '🔷 🇫🇮 Финляндия',
  '🔷 🇫🇮 Финляндия (xHTTP)',
  '🔷 🇸🇪 Швеция',
  '🔶 🇷🇺 Россия',
  '🎮 Игровой',
]

const node = (name: string) => ({
  recordId: name,
  name,
  type: name === DIRECT ? 'Direct' : 'Vless',
  history: [],
})

const group = (
  name: string,
  type: string,
  members: string[],
  now: string | null,
) => ({
  name,
  type,
  now,
  fixed: null,
  hidden: false,
  history: [],
  members: members.map((member) =>
    member === AUTO
      ? { kind: 'group', name: member }
      : { kind: 'node', name: member, recordId: member },
  ),
})

// The Default template: VPN groups start with Auto, direct ones with Direct, the own group has
// servers only, or Auto first as in the current template.
const view = (nows: Record<string, string>, ownAuto = false) =>
  ({
    groups: [
      group(AUTO, 'URLTest', SERVERS, '🔷 🇸🇪 Швеция'),
      group(
        '🚫 Заблокированные сервисы',
        'Selector',
        [AUTO, DIRECT, ...SERVERS],
        nows.blocked ?? AUTO,
      ),
      group(
        '▶️ YouTube',
        'Selector',
        [AUTO, DIRECT, ...SERVERS],
        nows.youtube ?? AUTO,
      ),
      group(
        '🇷🇺 Ру-сайты',
        'Selector',
        [DIRECT, AUTO, ...SERVERS],
        nows.ru ?? DIRECT,
      ),
      group(
        '⭐ Свои правила',
        'Selector',
        ownAuto ? [AUTO, ...SERVERS] : SERVERS,
        nows.own ?? SERVERS[0],
      ),
    ],
    records: Object.fromEntries(
      [DIRECT, ...SERVERS].map((name) => [name, node(name)]),
    ),
  }) as unknown as ProxyViewV1

describe('simple mode', () => {
  it('tells VPN groups from direct ones by their first member', () => {
    const split = splitServices(view({}))
    expect(split.vpn.map((item) => item.group.name)).toEqual([
      '🚫 Заблокированные сервисы',
      '▶️ YouTube',
    ])
    expect(split.direct.map((item) => item.group.name)).toEqual(['🇷🇺 Ру-сайты'])
    expect(split.own?.group.name).toBe('⭐ Свои правила')
  })

  it('offers countries without Russia and the game servers', () => {
    const split = splitServices(view({}))
    expect(simpleCountries(split.vpn[0]).map((item) => item.base)).toEqual([
      '🇫🇮 Финляндия',
      '🇸🇪 Швеция',
    ])
  })

  it('moves every VPN group and the own group to one server of the country', () => {
    const moves = simpleMoves(view({}), '🇫🇮 Финляндия')
    expect(moves.map((move) => [move.group, move.to])).toEqual([
      ['🚫 Заблокированные сервисы', '🔷 🇫🇮 Финляндия'],
      ['▶️ YouTube', '🔷 🇫🇮 Финляндия'],
    ])
  })

  it('keeps the variant the leading group is on and brings the others to it', () => {
    const moves = simpleMoves(
      view({ blocked: '🔷 🇫🇮 Финляндия (xHTTP)' }),
      '🇫🇮 Финляндия',
    )
    expect(moves.map((move) => [move.group, move.to])).toEqual([
      ['▶️ YouTube', '🔷 🇫🇮 Финляндия (xHTTP)'],
      ['⭐ Свои правила', '🔷 🇫🇮 Финляндия (xHTTP)'],
    ])
  })

  it('returns to Auto, the own group to the server Auto uses', () => {
    const moves = simpleMoves(view({ youtube: '🔷 🇫🇮 Финляндия' }), '')
    expect(moves.map((move) => [move.group, move.to])).toEqual([
      ['▶️ YouTube', AUTO],
      ['⭐ Свои правила', '🔷 🇸🇪 Швеция'],
    ])
  })

  it('puts the own group on Auto itself when it has Auto', () => {
    // Right after a core restart Auto names its first server until it is checked: following
    // that server would leave the own group behind once Auto moves.
    const moves = simpleMoves(view({ own: '🔷 🇫🇮 Финляндия' }, true), '')
    expect(moves.map((move) => [move.group, move.to])).toEqual([
      ['⭐ Свои правила', AUTO],
    ])
  })

  it('leaves the direct groups alone and does nothing when all agree', () => {
    const moves = simpleMoves(view({ own: '🔷 🇸🇪 Швеция' }), '')
    expect(moves).toEqual([])
  })

  it('treats a country gone from the subscription as Auto', () => {
    const moves = simpleMoves(view({ blocked: '🔷 🇸🇪 Швеция' }), '🇩🇪 Германия')
    expect(moves.map((move) => move.group)).toContain(
      '🚫 Заблокированные сервисы',
    )
  })

  it('starts in simple mode only when nobody set the groups apart', () => {
    expect(initialSimple(view({}))).toEqual({ simple: true, country: '' })
    expect(
      initialSimple(view({ blocked: '🔷 🇸🇪 Швеция', youtube: '🔷 🇸🇪 Швеция' })),
    ).toEqual({ simple: true, country: '🇸🇪 Швеция' })
    expect(initialSimple(view({ youtube: '🔷 🇸🇪 Швеция' }))).toEqual({
      simple: false,
      country: '',
    })
    expect(vpnAgree(splitServices(view({ youtube: '🔷 🇸🇪 Швеция' })))).toBe(
      false,
    )
  })
})
