import { describe, expect, it } from 'vitest'

import type { ProxyViewV1 } from '@/types/proxy-view'

import {
  initialSimple,
  rememberBefore,
  returnMoves,
  simpleCountries,
  simpleMoves,
  splitServices,
  trafficFlow,
  vpnAgree,
  vpnRows,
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

const GAMES = '🎮 Игры'
const OTHER = '🌐 Остальные незаблокированные сервисы'
const WARFRAME = '🎮 Warframe'

// The groups that are direct by default, as in the Default template. Warframe has servers only.
const viewWithRest = (nows: Record<string, string> = {}) => {
  const base = view({ own: AUTO, ...nows }, true)
  const direct = (name: string, now = DIRECT, servers = SERVERS) =>
    group(name, 'Selector', [DIRECT, AUTO, ...servers], now)
  return {
    ...base,
    groups: [
      ...base.groups,
      direct(OTHER, nows.other),
      // No Finland here, to see that such a group still goes through the VPN.
      direct(GAMES, nows.games, [SERVERS[2], SERVERS[4]]),
      group(WARFRAME, 'Selector', [SERVERS[2]], SERVERS[2]),
    ],
  } as unknown as ProxyViewV1
}

const names = (services: { group: { name: string } }[]) =>
  services.map((service) => service.group.name)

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

describe('simple mode: everything but Russian sites', () => {
  it('takes direct groups through the VPN on Auto, Russian sites stay', () => {
    const moves = simpleMoves(viewWithRest(), '')
    expect(moves.map((move) => [move.group, move.to])).toEqual([
      [OTHER, AUTO],
      [GAMES, AUTO],
    ])
  })

  it('takes them to the country, by Auto when a group has no such server', () => {
    const moves = simpleMoves(
      viewWithRest({
        blocked: SERVERS[0],
        youtube: SERVERS[0],
        own: SERVERS[0],
      }),
      '🇫🇮 Финляндия',
    )
    expect(moves.map((move) => [move.group, move.to])).toEqual([
      [OTHER, SERVERS[0]],
      [GAMES, AUTO],
    ])
  })

  it('still starts in simple mode: direct groups are not a choice by hand', () => {
    expect(initialSimple(viewWithRest())).toEqual({ simple: true, country: '' })
    expect(vpnAgree(splitServices(viewWithRest()))).toBe(true)
  })

  it('asks before it overrides a country picked for such a group by hand', () => {
    const picked = viewWithRest({ other: SERVERS[2] })
    expect(initialSimple(picked)?.simple).toBe(false)
    expect(vpnAgree(splitServices(picked))).toBe(false)
    expect(vpnRows(splitServices(picked)).at(-1)).toMatchObject({
      service: { group: { name: OTHER } },
      country: '🇸🇪 Швеция',
    })
  })

  it('remembers what the groups were on and returns them to it', () => {
    const before = viewWithRest({ other: SERVERS[2] })
    const split = splitServices(before)
    const remembered = simpleMoves(before, '', split).reduce(
      (saved, move) => rememberBefore(split, saved, move),
      {},
    )
    expect(remembered).toEqual({ [OTHER]: SERVERS[2], [GAMES]: DIRECT })

    // A later change of the country does not overwrite what was remembered.
    const on = splitServices(viewWithRest({ other: AUTO, games: AUTO }))
    const again = { group: GAMES, fixed: null, to: SERVERS[2] }
    expect(rememberBefore(on, remembered, again)).toEqual(remembered)

    const back = returnMoves(on, remembered)
    expect(back.moves.map((move) => [move.group, move.to])).toEqual([
      [OTHER, SERVERS[2]],
      [GAMES, DIRECT],
    ])
    expect(back.done).toEqual([])
  })

  it('returns a group to Direct when its server is gone, and then forgets it', () => {
    const gone = returnMoves(splitServices(viewWithRest({ other: AUTO })), {
      [OTHER]: '🔷 🇩🇪 Германия',
    })
    expect(gone.moves.map((move) => move.to)).toEqual([DIRECT])
    const done = returnMoves(splitServices(viewWithRest()), { [OTHER]: DIRECT })
    expect(done).toEqual({ moves: [], done: [OTHER] })
  })

  it('moves nothing once off when nothing was remembered', () => {
    const own = splitServices(viewWithRest({ games: SERVERS[2] }))
    expect(returnMoves(own, {})).toEqual({ moves: [], done: [] })
  })

  it('lists groups by the way they really go', () => {
    const off = trafficFlow(splitServices(viewWithRest()))
    expect(names(off.direct)).toEqual([OTHER, GAMES, '🇷🇺 Ру-сайты'])
    expect(names(off.vpn)).not.toContain(WARFRAME)
    const on = trafficFlow(
      splitServices(viewWithRest({ other: AUTO, games: AUTO })),
    )
    expect(names(on.direct)).toEqual(['🇷🇺 Ру-сайты'])
    expect(names(on.vpn)).toEqual(expect.arrayContaining([OTHER, GAMES]))
    // Tied to one country by the subscription: it does not go through the chosen one.
    expect(names(on.vpn)).not.toContain(WARFRAME)
  })
})
