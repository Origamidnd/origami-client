import { describe, expect, it } from 'vitest'

import {
  changeRoute,
  cleanDomain,
  cleanProcess,
  recentProcesses,
  removeRoute,
  routeKey,
  upsertRoute,
} from './routes'

describe('cleanProcess', () => {
  it('refuses the spaces the core rule would refuse (only a plain space is kept)', () => {
    // src-tauri enhance/origami_routes.rs valid_field: any other whitespace drops the rule.
    expect(cleanProcess('My\u00a0Game.exe')).toBeNull()
    expect(cleanProcess('My\tGame.exe')).toBeNull()
    expect(cleanProcess('My Game.exe')).toBe('My Game.exe')
  })

  it('keeps only the file name', () => {
    expect(cleanProcess('C:\\Games\\Tarkov\\EscapeFromTarkov.exe')).toBe(
      'EscapeFromTarkov.exe',
    )
    expect(cleanProcess('/usr/bin/firefox')).toBe('firefox')
  })

  it('allows spaces but not commas', () => {
    expect(cleanProcess(' League of Legends.exe ')).toBe(
      'League of Legends.exe',
    )
    expect(cleanProcess('evil.exe,DIRECT')).toBeNull()
    expect(cleanProcess('   ')).toBeNull()
  })
})

describe('cleanDomain', () => {
  it('takes the host out of a link', () => {
    expect(cleanDomain('https://www.Example.com/a?b#c')).toBe('example.com')
    expect(cleanDomain('*.example.org')).toBe('example.org')
    expect(cleanDomain('example.org:8443')).toBe('example.org')
  })

  it('keeps a Russian domain readable: the core side turns it into its own form', () => {
    expect(cleanDomain('https://www.Пример.РФ/news')).toBe('пример.рф')
  })

  it('keeps an address as it is', () => {
    expect(cleanDomain('http://203.0.113.7:8080/x')).toBe('203.0.113.7')
    expect(cleanDomain('https://[2001:DB8::1]/x')).toBe('2001:db8::1')
    expect(cleanDomain('2001:db8::1')).toBe('2001:db8::1')
  })

  it('refuses what is not a domain', () => {
    expect(cleanDomain('300.1.2.3')).toBeNull()
    // The core side drops these, so they must not look added.
    expect(cleanDomain('test.1')).toBeNull()
    expect(cleanDomain('12:34:56')).toBeNull()
    // A whole network would quietly become one address.
    expect(cleanDomain('203.0.113.0/24')).toBeNull()
    expect(cleanDomain('2001:db8::/32')).toBeNull()
    expect(cleanDomain('localhost')).toBeNull()
    expect(cleanDomain('not a domain')).toBeNull()
  })
})

describe('upsertRoute', () => {
  it('changes the way of an app already routed instead of adding it twice', () => {
    const routes = [{ kind: 'app', value: 'Steam.exe', via: 'direct' }]
    expect(
      upsertRoute(routes, { kind: 'app', value: 'steam.exe', via: 'vpn' }),
    ).toEqual([{ kind: 'app', value: 'steam.exe', via: 'vpn' }])
  })

  it('adds a new one at the end', () => {
    const routes = [{ kind: 'app', value: 'a.exe', via: 'direct' }]
    expect(
      upsertRoute(routes, { kind: 'site', value: 'a.com', via: 'vpn' }),
    ).toHaveLength(2)
  })
})

describe('recentProcesses', () => {
  const conn = (process?: string) =>
    ({ metadata: { process } }) as unknown as IConnectionsItem

  it('lists busy programs first, without the core and routed ones', () => {
    const list = recentProcesses(
      [
        conn('chrome.exe'),
        conn('steam.exe'),
        conn('chrome.exe'),
        conn('verge-mihomo.exe'),
        conn('Discord.exe'),
        conn(undefined),
      ],
      [{ kind: 'app', value: 'discord.exe', via: 'vpn' }],
    )
    expect(list).toEqual(['chrome.exe', 'steam.exe'])
  })
})

describe('programs with the same file name', () => {
  const alpha = {
    kind: 'app',
    value: 'Launcher.exe',
    via: 'direct',
    folder: 'C:\\Games\\Alpha',
  } as const
  const beta = { ...alpha, folder: 'C:\\Games\\Beta' } as const
  const site = { kind: 'site', value: 'example.com', via: 'direct' } as const

  it('are two rows', () => {
    expect(routeKey(alpha)).not.toBe(routeKey(beta))
    expect(routeKey(alpha)).toBe(
      routeKey({ ...alpha, value: 'launcher.EXE', folder: 'c:\\games\\alpha' }),
    )
  })

  it('change one at a time', () => {
    expect(changeRoute([alpha, beta], beta, 'vpn')).toEqual([
      alpha,
      { ...beta, via: 'vpn' },
    ])
    expect(upsertRoute([alpha], beta)).toEqual([alpha, beta])
  })

  it('go one at a time', () => {
    expect(removeRoute([alpha, beta, site], alpha)).toEqual([beta, site])
  })

  it('keep what was linked to the route since the list was drawn', () => {
    const saved = { ...alpha, also_folders: ['C:\\Games\\Gamma'] }
    expect(changeRoute([saved], alpha, 'vpn')).toEqual([
      { ...saved, via: 'vpn' },
    ])
    expect(changeRoute([beta], alpha, 'vpn')).toEqual([beta])
  })

  it('does not split a program whose file name is its own', () => {
    const game = { ...alpha, value: 'Dota2.exe' }
    expect(removeRoute([game], { ...game, folder: 'C:\\Games\\Beta' })).toEqual(
      [],
    )
  })
})
