import { describe, expect, it } from 'vitest'

import type { ProxyViewV1 } from '@/types/proxy-view'

import {
  agreedCountry,
  changedElsewhere,
  countryGone,
  initialSimple,
  rememberBefore,
  returnMoves,
  settle,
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
    const off = trafficFlow(splitServices(viewWithRest()), [])
    expect(names(off.direct)).toEqual([OTHER, GAMES, '🇷🇺 Ру-сайты'])
    expect(names(off.vpn)).not.toContain(WARFRAME)
    const on = trafficFlow(
      splitServices(viewWithRest({ other: AUTO, games: AUTO })),
      [],
    )
    expect(names(on.direct)).toEqual(['🇷🇺 Ру-сайты'])
    expect(names(on.vpn)).toEqual(expect.arrayContaining([OTHER, GAMES]))
    // Tied to one country by the subscription: it does not go through the chosen one.
    expect(names(on.vpn)).not.toContain(WARFRAME)
  })
})

describe('simple mode: what the screens say', () => {
  const FI = '🇫🇮 Финляндия'

  it('lists own rules as going through the VPN only when one of them does', () => {
    const split = splitServices(view({}))
    const own = '⭐ Свои правила'
    const rule = (via: string) => ({ kind: 'site', value: 'a.com', via })
    expect(names(trafficFlow(split, [rule('direct')]).vpn)).not.toContain(own)
    expect(names(trafficFlow(split, []).vpn)).not.toContain(own)
    expect(
      names(trafficFlow(split, [rule('direct'), rule('vpn')]).vpn),
    ).toContain(own)
  })

  it('knows the chosen country is no longer in the subscription', () => {
    const leader = splitServices(view({})).vpn[0]
    expect(countryGone(leader, '🇩🇪 Германия')).toBe(true)
    expect(countryGone(leader, FI)).toBe(false)
    expect(countryGone(leader, '')).toBe(false)
  })

  it('does not call a group it put on Auto itself a different country', () => {
    // Games have no Finnish server, so simple mode keeps them on Auto.
    const split = splitServices(
      viewWithRest({
        blocked: SERVERS[0],
        youtube: SERVERS[0],
        other: SERVERS[0],
        games: AUTO,
      }),
    )
    expect(agreedCountry(split)).toBe(FI)
    expect(vpnAgree(split)).toBe(true)
  })

  it('still sees a service left on Auto by hand as a different way', () => {
    const split = splitServices(view({ blocked: SERVERS[0] }))
    expect(agreedCountry(split)).toBeNull()
  })

  it('does not count the groups that are still on their way back', () => {
    const split = splitServices(
      viewWithRest({
        blocked: SERVERS[0],
        youtube: SERVERS[0],
        other: SERVERS[2],
      }),
    )
    expect(vpnAgree(split)).toBe(false)
    expect(agreedCountry(split, [OTHER])).toBe(FI)
  })
})

describe('simple mode: a choice made elsewhere', () => {
  const FI = '🇫🇮 Финляндия'
  const onFinland = {
    blocked: SERVERS[0],
    youtube: SERVERS[0],
    own: SERVERS[0],
  }
  const settled = settle(splitServices(view(onFinland)), FI)
  const look = (nows: Record<string, string>, country = FI) => {
    const now = view(nows)
    return changedElsewhere(
      settled,
      splitServices(now),
      country,
      simpleMoves(now, country),
    )
  }

  it('is told from the moves of simple mode itself', () => {
    expect(look({ ...onFinland, youtube: SERVERS[2] })).toBe('▶️ YouTube')
    expect(look({ ...onFinland, blocked: SERVERS[2] })).toBe(
      '🚫 Заблокированные сервисы',
    )
  })

  it('is not a new country, a variant switch or a restarted core', () => {
    expect(look(onFinland, '🇸🇪 Швеция')).toBeNull()
    // The leading group moved inside its country; the others only follow it.
    expect(look({ ...onFinland, blocked: SERVERS[1] })).toBeNull()
    expect(look({ blocked: AUTO, youtube: AUTO, own: SERVERS[0] })).toBeNull()
  })

  it('is not a server that left the subscription', () => {
    const now = view({ ...onFinland, youtube: AUTO })
    const youtube = now.groups.find((item) => item.name === '▶️ YouTube')
    if (youtube) {
      youtube.members = youtube.members.filter(
        (member) => member.name !== SERVERS[0],
      )
    }
    const split = splitServices(now)
    expect(
      changedElsewhere(settled, split, FI, [
        { group: '▶️ YouTube', fixed: null, to: SERVERS[1] },
      ]),
    ).toBeNull()
  })
})
