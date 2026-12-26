import { describe, expect, it } from 'vitest'

import {
  maskServerAddresses,
  ConnectionLog,
  connectionLines,
  connectionsForSending,
  defaultChosen,
  logTime,
  maskUserFolder,
  recentFailures,
  reportableCoreErrors,
  selectRows,
  withFailures,
} from './connection-log'

const START = Date.parse('2026-11-06T12:00:00Z')
const MINUTE = 60 * 1000

const conn = (
  id: string,
  process: string,
  host: string,
  download = 0,
  chains = ['Finland', 'Games'],
  extra: Partial<IConnectionsItem['metadata']> = {},
) =>
  ({
    id,
    metadata: {
      network: 'tcp',
      type: 'Tun',
      host,
      destinationIP: '1.2.3.4',
      destinationPort: '443',
      process,
      processPath: `C:\\Users\\tester\\Games\\${process}`,
      ...extra,
    },
    upload: 10,
    download,
    start: new Date(START).toISOString(),
    chains,
    rule: 'RuleSet',
    rulePayload: 'games',
  }) as unknown as IConnectionsItem

describe('ConnectionLog', () => {
  it('adds up bytes and connections of one destination', () => {
    const log = new ConnectionLog()
    log.add([conn('a', 'wow.exe', 'x.com', 100)], START)
    log.add([conn('a', 'wow.exe', 'x.com', 300)], START + 5000)
    log.add(
      [conn('a', 'wow.exe', 'x.com', 300), conn('b', 'wow.exe', 'x.com', 50)],
      START + 10000,
    )
    const [row] = log.list(START + 10000)
    expect(row.count).toBe(2)
    expect(row.download).toBe(350)
    expect(row.open).toBe(true)
    expect(row.failed).toBe(false)
  })

  it('keeps a changed server as its own row, so the change can be seen', () => {
    const log = new ConnectionLog()
    log.add([conn('a', 'wow.exe', 'x.com', 5, ['Finland', 'Games'])], START)
    log.add(
      [conn('b', 'wow.exe', 'x.com', 5, ['Turkey', 'Games'])],
      START + 5000,
    )
    const rows = log.list(START + 5000)
    const byChain = (chain: string) => rows.find((row) => row.chain === chain)
    expect(rows).toHaveLength(2)
    expect(byChain('Turkey < Games')?.open).toBe(true)
    expect(byChain('Finland < Games')?.open).toBe(false)
  })

  it('takes a connection closed without an answer for failed', () => {
    const log = new ConnectionLog()
    log.add([conn('a', 'wow.exe', 'x.com', 0)], START)
    log.add([], START + 5000)
    expect(log.list(START + 5000)[0].failed).toBe(true)
  })

  it('does not call a connection open when polling has stopped', () => {
    const log = new ConnectionLog()
    log.add([conn('a', 'wow.exe', 'x.com', 5)], START)
    expect(log.list(START + 5 * MINUTE)[0].open).toBe(false)
  })

  it('forgets what closed long ago', () => {
    const log = new ConnectionLog()
    log.add([conn('a', 'wow.exe', 'x.com', 5)], START)
    log.add([], START + 5000)
    expect(log.list(START + 14 * MINUTE)).toHaveLength(1)
    expect(log.list(START + 16 * MINUTE)).toHaveLength(0)
    log.add([], START + 16 * MINUTE)
    expect(log.list(START + 16 * MINUTE)).toHaveLength(0)
  })

  it('forgets what was open when the VPN went off', () => {
    const log = new ConnectionLog()
    log.add([conn('a', 'chrome.exe', 'private.example', 0)], START)
    expect(log.list(START + 14 * MINUTE)).toHaveLength(1)
    expect(log.list(START + 120 * MINUTE)).toHaveLength(0)
    // Back on two hours later: the old connection is gone, but it did not close just now.
    log.add([], START + 120 * MINUTE)
    expect(log.list(START + 120 * MINUTE)).toHaveLength(0)
  })

  it('does not take a connection cut by switching off for failed', () => {
    const log = new ConnectionLog()
    log.add([conn('a', 'wow.exe', 'x.com', 0)], START)
    log.add([], START + 5 * MINUTE)
    expect(log.list(START + 5 * MINUTE)[0].failed).toBe(false)
  })

  it('leaves out the core and this app', () => {
    const log = new ConnectionLog()
    log.add(
      [
        conn('a', '', 'dns.google', 5, ['DIRECT'], { type: 'Inner' }),
        conn('b', 'origamivpn.exe', 'x.com', 5),
      ],
      START,
    )
    expect(log.list(START)).toHaveLength(0)
  })

  it('stays within its size', () => {
    const log = new ConnectionLog()
    for (let i = 0; i < 1100; i += 1) {
      log.add([conn(String(i), 'app.exe', `h${i}.com`, 5)], START + i)
    }
    expect(log.list(START + 1100).length).toBeLessThanOrEqual(1000)
  })
})

describe('what is sent', () => {
  const rows = () => {
    const log = new ConnectionLog()
    log.add(
      [
        conn('a', 'wow.exe', 'x.com', 5),
        conn('b', 'chrome.exe', 'private.example', 5),
        conn('c', 'chrome.exe', 'broken.example', 0),
        conn('d', '', 'unknown.example', 5),
        conn('e', 'telegram.exe', 'tg.example', 5),
      ],
      START,
    )
    log.add(
      [
        conn('a', 'wow.exe', 'x.com', 5),
        conn('b', 'chrome.exe', 'private.example', 5),
        conn('d', '', 'unknown.example', 5),
        conn('e', 'telegram.exe', 'tg.example', 5),
      ],
      START + 5000,
    )
    return log.list(START + 5000)
  }

  it('ticks everything except browsers', () => {
    expect(defaultChosen(rows()).sort()).toEqual(['telegram.exe', 'wow.exe'])
  })

  it('takes only logged errors from a browser left unticked', () => {
    const data = withFailures(rows(), [
      {
        network: 'tcp',
        process: 'chrome.exe',
        host: 'logged.example',
        port: '443',
        chain: 'DIRECT',
        rule: 'Match',
        error: 'i/o timeout',
        at: START,
      },
    ])
    const hosts = selectRows(data, defaultChosen(data)).map((row) => row.host)
    expect(hosts).toContain('x.com')
    expect(hosts).toContain('logged.example')
    expect(hosts).not.toContain('private.example')
    expect(hosts).not.toContain('unknown.example')
    // Closed empty, which a browser does with a connection it opened ahead and did not use.
    expect(hosts).not.toContain('broken.example')
  })

  it('takes a browser in full when it is ticked', () => {
    const hosts = selectRows(rows(), ['chrome.exe']).map((row) => row.host)
    expect(hosts).toContain('private.example')
    expect(hosts).not.toContain('x.com')
  })

  it('leaves out a program when it is unticked', () => {
    const data = rows()
    const chosen = defaultChosen(data).filter((n) => n !== 'telegram.exe')
    expect(selectRows(data, chosen).map((row) => row.host)).not.toContain(
      'tg.example',
    )
  })

  it('hides the account name in paths and rules', () => {
    expect(maskUserFolder('C:\\Users\\tester\\Games\\a.exe')).toBe(
      'C:\\Users\\*\\Games\\a.exe',
    )
    expect(maskUserFolder('(?i)^C:\\\\Users\\\\tester\\\\Games\\\\.*')).toBe(
      '(?i)^C:\\\\Users\\\\*\\\\Games\\\\.*',
    )
    expect(maskUserFolder('/home/tester/game/a')).toBe('/home/*/game/a')
    const [row] = connectionsForSending(rows())
    expect(row.path).toContain('Users\\*\\')
    expect(JSON.stringify(connectionsForSending(rows()))).not.toContain(
      'tester',
    )
  })

  it('hides the account name in what the core logged too', () => {
    const pattern = '^C:\\\\Users\\\\Ivan\\.Petrov\\\\game'
    const [row] = connectionsForSending([
      {
        ...rows()[0],
        rule: `ProcessPathRegex/${pattern}`,
        rulePayload: pattern,
        error: 'open C:\\Users\\Ivan.Petrov\\a: denied',
      },
    ])
    expect(JSON.stringify(row)).not.toMatch(/Ivan|Petrov/)
  })

  it('puts failures first and stays within the limit', () => {
    const many = Array.from({ length: 400 }, (_, i) => ({
      ...rows()[0],
      host: `h${i}`,
      failed: i === 399,
      last: START + i,
    }))
    const sent = connectionsForSending(many)
    expect(sent).toHaveLength(300)
    expect(sent[0].host).toBe('h399')
    expect(connectionLines(many)).toHaveLength(30)
  })
})

describe('core log', () => {
  const NOW = new Date(2026, 10, 6, 12, 0, 0).getTime()
  const line = (process: string, host: string) =>
    `[TCP] dial Games (match RuleSet/x) 127.0.0.1:5(${process}) --> ${host}:443 error: i/o timeout`

  it('reads the time of a line', () => {
    expect(logTime('11-06 11:59:30', NOW)).toBe(NOW - 30000)
    expect(logTime('12-31 23:59:00', NOW)).toBeLessThan(NOW)
    expect(logTime('no time', NOW)).toBeNull()
    expect(logTime(undefined, NOW)).toBeNull()
  })

  it('adds a failure to its connection or as a new one', () => {
    const logs = [
      {
        type: 'warning',
        time: '11-06 11:59:00',
        payload: line('a.exe', 'new.com'),
      },
      {
        type: 'warning',
        time: '10-06 11:59:00',
        payload: line('a.exe', 'old.com'),
      },
    ]
    const failures = recentFailures(logs, NOW)
    expect(failures).toHaveLength(1)
    const rows = withFailures([], failures)
    expect(rows[0].host).toBe('new.com')
    expect(rows[0].failed).toBe(true)
    expect(rows[0].error).toBe('i/o timeout')
  })

  it('shows how long a destination kept failing', () => {
    const failure = (at: number, process = 'a.exe') => ({
      network: 'tcp',
      process,
      host: 'down.com',
      port: '443',
      chain: 'Games',
      rule: 'Match/',
      error: 'i/o timeout',
      at,
    })
    const [row] = withFailures(
      [],
      [failure(NOW - 3000), failure(NOW - 2000, ''), failure(NOW - 1000, '')],
    )
    expect(row.count).toBe(3)
    expect(row.first).toBe(NOW - 3000)
    expect(row.last).toBe(NOW - 1000)
  })

  it('keeps out the addresses of an unticked program and old ones', () => {
    const time = '11-06 11:59:00'
    const logs = [
      { type: 'error', time, payload: 'plain core trouble' },
      { type: 'warning', time, payload: line('wow.exe', 'ok.com') },
      { type: 'warning', time, payload: line('secret.exe', 'secret.com') },
      { type: 'warning', time, payload: line('chrome.exe', 'broken.com') },
      {
        type: 'warning',
        time: '10-06 11:59:00',
        payload: line('wow.exe', 'old.com'),
      },
      { type: 'warning', time, payload: 'unknown form a --> secret.org' },
      { type: 'info', time, payload: 'not an error' },
    ]
    const text = reportableCoreErrors(logs, ['wow.exe'], NOW).join('\n')
    expect(text).toContain('plain core trouble')
    expect(text).toContain('ok.com')
    expect(text).toContain('broken.com')
    expect(text).not.toContain('secret')
    expect(text).not.toContain('old.com')
    expect(text).not.toContain('not an error')
  })
})

describe('maskServerAddresses', () => {
  // Shapes from the core: "[%s] dial %s %s --> %s error: %s" around "%s connect error: %w".
  const coreError =
    '[TCP] dial 🚫 Blocked (match RuleSet/blocked) 127.0.0.1:50312(chrome.exe) --> youtube.com:443 error: ' +
    'fi.example-vpn.net:443 connect error: dial tcp 203.0.113.7:443: i/o timeout'

  it('hides the server and its IP but keeps the site, the program and the reason', () => {
    const masked = maskServerAddresses(coreError)
    expect(masked).not.toContain('fi.example-vpn.net')
    expect(masked).not.toContain('203.0.113.7')
    expect(masked).toContain('youtube.com:443')
    expect(masked).toContain('chrome.exe')
    expect(masked).toContain('i/o timeout')
  })

  it('hides IPv6 server addresses and the udp form', () => {
    const masked = maskServerAddresses(
      'se.example-vpn.net:8443 udp connect error: dial udp [2a01:4f8:c0c:1234::1]:8443: refused',
    )
    expect(masked).not.toContain('se.example-vpn.net')
    expect(masked).not.toContain('2a01:4f8')
  })

  it('leaves times and versions alone', () => {
    const line = 'game.exe 12:30:45-12:31:02 core v1.19.33'
    expect(maskServerAddresses(line)).toBe(line)
  })
})
