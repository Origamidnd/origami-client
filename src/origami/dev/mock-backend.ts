// Dev-only fake backend for previewing the UI in a plain browser (origami/dev/preview.html).
import { mockIPC, mockWindows } from '@tauri-apps/api/mocks'

const DAY = 24 * 60 * 60

const params = new URLSearchParams(location.search)
const theme = params.get('theme') === 'dark' ? 'dark' : 'light'
let updateChanged = false

// `mockDead = 'Швеция'` in the console: the server whose name ends so stops answering from then on,
// while the other variants of its country still do.
const isDead = (name: string) => {
  const dead = (window as { mockDead?: string }).mockDead
  return dead !== undefined && name.endsWith(dead)
}

const verge: Record<string, unknown> = {
  language: params.get('lang') ?? 'ru',
  theme_mode: theme,
  enable_system_proxy: params.get('on') === '1',
  origami_ai_only: params.get('ai') === '1',
  enable_tun_mode: false,
  // `?simple=` opens in simple mode: Auto when empty, or a country such as "🇸🇪 Швеция".
  ...(params.has('simple') && {
    origami_simple_mode: true,
    origami_simple_country: params.get('simple') ?? '',
  }),
  // `?routes=1` starts with a couple of own rules (Servers tab, "Свои правила").
  origami_routes:
    params.get('routes') === '1'
      ? [
          { kind: 'app', value: 'League of Legends.exe', via: 'direct' },
          { kind: 'site', value: 'rutracker.org', via: 'vpn' },
        ]
      : [],
  menu_icon: 'monochrome',
  clash_core: 'verge-mihomo',
  verge_mixed_port: 7897,
  proxy_auto_config: false,
  notice_position: 'top-right',
  traffic_graph: true,
}

const sysproxy = {
  enable: params.get('on') === '1',
  server: params.get('on') === '1' ? '127.0.0.1:7897' : '',
  bypass: '',
}

const servers = [
  ['Финляндия', 18],
  ['Литва', 31],
  ['Польша', 39],
  ['Нидерланды', 46],
  ['Эстония', 52],
] as const

interface GroupsFixture {
  nodes: [string, string][]
  groups: { name: string; type: string; hidden: boolean; members: string[] }[]
}

// `?real=1` previews the real group layout from fixtures/subscription-groups.json: names only,
// generated locally from a subscription and kept out of git.
const fixtures = import.meta.glob<{ default: GroupsFixture }>(
  './fixtures/subscription-groups.json',
  { eager: true },
)
const fixtureGroups =
  params.get('real') === '1' ? Object.values(fixtures)[0]?.default : undefined

// The core adds the own rules selector to every config (src-tauri enhance/origami_routes.rs):
// the blocked sites group's members without the direct outbound.
const withOwnGroup = (fixture: GroupsFixture): GroupsFixture => {
  const source = fixture.groups.find((g) => /заблокир/i.test(g.name))
  if (!source || /остальн/i.test(source.name)) return fixture
  const direct = new Set(
    fixture.nodes.filter(([, type]) => type === 'direct').map(([name]) => name),
  )
  return {
    ...fixture,
    groups: [
      ...fixture.groups,
      {
        name: '⭐ Свои правила',
        type: 'select',
        hidden: false,
        members: source.members.filter((name) => !direct.has(name)),
      },
    ],
  }
}
const realGroups = fixtureGroups && withOwnGroup(fixtureGroups)

const GROUP_TYPES: Record<string, string> = {
  select: 'Selector',
  'url-test': 'URLTest',
  fallback: 'Fallback',
  'load-balance': 'LoadBalance',
}

const groupNow: Record<string, string> = {}

const realProxyView = (fixture: GroupsFixture) => {
  const groupNames = new Set(fixture.groups.map((g) => g.name))
  const recordIds = new Map(fixture.nodes.map(([name], i) => [name, `r${i}`]))
  const records = Object.fromEntries(
    fixture.nodes.map(([name, type], i) => [
      `r${i}`,
      {
        ...caps,
        recordId: `r${i}`,
        name,
        type:
          type === 'direct'
            ? 'Direct'
            : type === 'hysteria2'
              ? 'Hysteria2'
              : 'Vless',
        alive: true,
        history:
          type === 'direct'
            ? []
            : history(isDead(name) ? 0 : 20 + ((i * 37) % 140)),
        source: { kind: 'core', proxyName: name },
      },
    ]),
  )
  return {
    schemaVersion: 1,
    orderSource: 'runtime',
    providerState: 'ready',
    global: null,
    direct: 'DIRECT',
    groups: fixture.groups.map((g) => ({
      ...caps,
      name: g.name,
      type: GROUP_TYPES[g.type] ?? 'Selector',
      alive: true,
      hidden: g.hidden,
      now: groupNow[g.name] ?? g.members[0],
      history: [],
      members: g.members.map((name) =>
        groupNames.has(name)
          ? { kind: 'group' as const, name }
          : {
              kind: 'node' as const,
              name,
              recordId: recordIds.get(name) ?? name,
            },
      ),
    })),
    records,
    standalone: [],
    providers: [],
  }
}

const history = (delay: number) => [{ time: new Date().toISOString(), delay }]
const caps = { udp: true, xudp: false, tfo: false, mptcp: false, smux: false }

const proxyView = () => {
  if (realGroups) return realProxyView(realGroups)
  const records = Object.fromEntries(
    servers.map(([name, delay], i) => [
      `n${i}`,
      {
        ...caps,
        recordId: `n${i}`,
        name,
        type: 'Vless',
        alive: true,
        history: history(delay),
        source: { kind: 'core', proxyName: name },
      },
    ]),
  )
  const members = servers.map(([name], i) => ({
    kind: 'node' as const,
    name,
    recordId: `n${i}`,
  }))
  return {
    schemaVersion: 1,
    orderSource: 'runtime',
    providerState: 'ready',
    global: null,
    direct: 'DIRECT',
    groups: [
      {
        ...caps,
        name: 'OrigamiVPN',
        type: 'Selector',
        alive: true,
        now: selected,
        history: [],
        members,
      },
    ],
    records,
    standalone: [],
    providers: [],
  }
}

let selected: string = servers[0][0]

const profiles = {
  current: 'R1',
  items: [
    {
      uid: 'R1',
      type: 'remote',
      name: 'OrigamiVPN',
      url: 'https://sub.origamivpn.pro/example',
      updated: Math.floor(Date.now() / 1000) - 3 * 3600,
      extra: {
        upload: 1.2e9,
        download: 13.1e9,
        // `?spent=1`: the 15 MB of the Telegram-only days are used up.
        total: params.get('spent') === '1' ? 15 * 1024 ** 2 : 0,
        expire:
          Math.floor(Date.now() / 1000 / DAY) * DAY +
          Number(params.get('days') ?? 23) * DAY -
          3600,
      },
      option: { update_interval: 720, allow_auto_update: true },
      home: 'https://lk.origamivpn.pro',
      announce:
        'Здесь появляются сообщения от OrigamiVPN: плановые работы, новые серверы, важные новости.',
      support: 'https://t.me/Origami_Dragons',
      selected: [{ name: 'OrigamiVPN', now: servers[0][0] }],
    },
    // A second subscription, so the subscription tab shows several rows (`?subs=1` hides it).
    ...(params.get('subs') === '1'
      ? []
      : [
          {
            uid: 'R2',
            type: 'remote',
            name: 'OrigamiVPN - Обход БС',
            url: 'https://sub.origamivpn.pro/example-bs',
            updated: Math.floor(Date.now() / 1000) - 26 * 3600,
            extra: {
              upload: 0.2e9,
              download: 3.4e9,
              total: 50e9,
              expire: Math.floor(Date.now() / 1000) + 9 * DAY,
            },
            option: { update_interval: 1440, allow_auto_update: true },
            selected: [],
          },
        ]),
  ],
}

// `?service=1` previews a machine with the OrigamiVPN service installed.
const withService = params.get('service') === '1'
// With ?empty=1 the first launch can add a link; after that the usual subscription is there.
let imported = false

const runState = {
  mode: withService ? 'Service' : 'Sidecar',
  service: withService ? 'ready' : 'notInstalled',
  serviceUnavailableReason: null,
  pendingAction: null,
  sidecarAllowed: true,
  isAdmin: false,
  opInFlight: false,
  serviceUsable: withService,
  tunCapable: withService,
  serviceNeedsAttention: false,
}

const MOCK_RULES = [
  {
    type: 'ProcessName',
    payload: 'EscapeFromTarkov.exe',
    proxy: '⭐ Свои правила',
    size: -1,
  },
  { type: 'DomainSuffix', payload: 'rutracker.org', proxy: 'DIRECT', size: -1 },
  {
    type: 'RuleSet',
    payload: 'ru-blocked',
    proxy: '🚫 Заблокированные сервисы',
    size: 48213,
  },
  {
    type: 'DomainSuffix',
    payload: 'youtube.com',
    proxy: '▶️ YouTube',
    size: -1,
  },
  { type: 'GeoSite', payload: 'category-ru', proxy: '🇷🇺 Ру-сайты', size: 9031 },
  { type: 'IPCIDR', payload: '10.0.0.0/8', proxy: 'DIRECT', size: -1 },
  {
    type: 'Match',
    payload: '',
    proxy: '🌐 Остальные незаблокированные сервисы',
    size: -1,
  },
]

const connectionsStart = Date.now() - 95_000
const mockConnections = () =>
  [
    [
      'www.youtube.com',
      'msedge.exe',
      ['▶️ YouTube', '🎲 Авто-выбор (Лучший пинг)', '🔷 🇫🇮 Финляндия'],
      'DomainSuffix',
      'youtube.com',
    ],
    [
      'discord.com',
      'Discord.exe',
      ['💬 Discord', '🎲 Авто-выбор (Лучший пинг)', '🔷 🇳🇱 Нидерланды'],
      'DomainSuffix',
      'discord.com',
    ],
    [
      'prod.escapefromtarkov.com',
      'EscapeFromTarkov.exe',
      ['⭐ Свои правила', '🔷 🇫🇮 Финляндия'],
      'ProcessName',
      'EscapeFromTarkov.exe',
    ],
    [
      'gosuslugi.ru',
      'msedge.exe',
      ['🇷🇺 Ру-сайты', 'DIRECT'],
      'GeoSite',
      'category-ru',
    ],
    [
      'api.openai.com',
      'msedge.exe',
      ['🤖 Нейросети (AI)', '🔶 🇺🇸 США'],
      'RuleSet',
      'ai',
    ],
    [
      'eu.actual.battle.net',
      'Wow.exe',
      ['🎮 Игры', 'DIRECT'],
      'ProcessNameRegex',
      'wow',
      'C:\\Program Files (x86)\\World of Warcraft\\_retail_\\Wow.exe',
    ],
    [
      'account.battle.net',
      'Battle.net.exe',
      ['🎮 Игры', 'DIRECT'],
      'ProcessName',
      'Battle.net.exe',
      'C:\\Program Files (x86)\\Battle.net\\Battle.net.exe',
    ],
    [
      'eu.version.battle.net',
      'Agent.exe',
      ['🎮 Игры', 'DIRECT'],
      'ProcessPathRegex',
      'agent',
      'C:\\ProgramData\\Battle.net\\Agent\\Agent.9852\\Agent.exe',
    ],
    [
      'example.com',
      'game.exe',
      ['🌐 Остальные незаблокированные сервисы', 'DIRECT'],
      'Match',
      '',
      'D:\\Games\\My Game\\bin\\x64\\game.exe',
    ],
    [
      'example.org',
      'launcher.exe',
      ['🌐 Остальные незаблокированные сервисы', 'DIRECT'],
      'Match',
      '',
      'C:\\Some Launcher\\launcher.exe',
    ],
  ].map(([host, process, chains, rule, payload, path], i) => {
    const age = (Date.now() - connectionsStart) / 1000
    return {
      id: `c${i}`,
      metadata: {
        network: 'tcp',
        type: 'Tun',
        host,
        sourceIP: '198.18.0.1',
        sourcePort: String(50000 + i),
        destinationPort: '443',
        destinationIP: '',
        process,
        processPath: path ?? `C:\\Program Files\\${process}`,
      },
      upload: Math.round(age * 1800 * (i + 1)),
      download: Math.round(age * 24000 * (10 - i)),
      start: new Date(connectionsStart + i * 7000).toISOString(),
      chains: [...(chains as string[])].reverse(),
      rule,
      rulePayload: payload,
    }
  })

const handlers: Record<string, (args: any) => unknown> = {
  get_verge_config: () => verge,
  // slow=1 answers after 3 seconds, to look at "Подключаю" and press "Отменить".
  patch_verge_config: async ({ payload }) => {
    if (params.get('slow') === '1')
      await new Promise((resolve) => setTimeout(resolve, 3000))
    Object.assign(verge, payload)
    if ('enable_system_proxy' in payload) {
      sysproxy.enable = !!payload.enable_system_proxy
      sysproxy.server = sysproxy.enable ? '127.0.0.1:7897' : ''
    }
    return null
  },
  import_profile: ({ url }) => {
    const status = /status=(\d{3})/.exec(url)?.[1]
    if (status) {
      throw `failed to fetch remote profile with status ${status}`
    }
    imported = true
    return null
  },
  enhance_profiles: () => ({ status: 'valid' }),
  get_profiles: () =>
    params.get('empty') && !imported ? { current: null, items: [] } : profiles,
  update_profile: async ({ index }) => {
    await new Promise((resolve) => setTimeout(resolve, 800))
    const item = profiles.items.find((entry) => entry.uid === index)
    if (item) item.updated = Math.floor(Date.now() / 1000)
    return null
  },
  patch_profiles_config: ({ profiles: selection }) => {
    if (selection.current) profiles.current = selection.current
    return { status: 'valid' }
  },
  patch_profile: ({ index, profile }) => {
    const item = profiles.items.find((entry) => entry.uid === index)
    if (item && profile.option)
      item.option = { ...item.option, ...profile.option }
    return null
  },
  get_runtime_state: () => runState,
  get_sys_proxy: () => sysproxy,
  // As core/ai_guard.rs writes it while the switch is on.
  get_auto_proxy: () => ({
    enable: !!verge.origami_ai_only,
    url: `http://127.0.0.1:33331/commands/ai/40001/7897/${verge.enable_system_proxy ? 'vpn' : 'direct'}`,
  }),
  get_clash_info: () => ({
    mixed_port: 7897,
    socks_port: 0,
    port: 0,
    server: '127.0.0.1:9097',
    secret: '',
  }),
  get_runtime_config: () => ({ 'mixed-port': 7897, mode: 'rule' }),
  get_proxy_view: () => proxyView(),
  get_app_uptime: () => 3600 * 1000,
  get_embedded_server_port: () => 33331,
  get_system_hostname: () => 'origami-pc',
  get_network_interfaces: () => [],
  get_pending_failures: () => [],
  get_runtime_logs: () => ({}),
  test_delay: async ({ url }) => {
    await new Promise((resolve) =>
      setTimeout(resolve, 300 + Math.random() * 600),
    )
    // `?fail=1` shows a blocked service in the connection check.
    return params.get('fail') === '1' && url.includes('instagram')
      ? 10000
      : Math.round(80 + Math.random() * 250)
  },
  get_clash_logs: () => [
    'time="2026-11-02T06:40:00Z" level=warning msg="[TCP] dial OrigamiVPN error: i/o timeout"',
  ],
  // `?pm=pacman` previews an Arch install that pacman updates.
  get_package_manager: () => params.get('pm'),
  get_system_info: () => ({
    system_name: 'Windows',
    system_version: '11 (26100)',
  }),
  // Delay check from the Servers tab: about one in eight servers does not answer.
  'plugin:mihomo|delay_proxy_by_name': async ({ proxyName }) => {
    await new Promise((resolve) =>
      setTimeout(resolve, 200 + Math.random() * 500),
    )
    const hash = [...String(proxyName)].reduce(
      (sum, ch) => sum + ch.charCodeAt(0),
      0,
    )
    // alive=1 keeps every server answering, for screenshots.
    if (isDead(String(proxyName))) return { delay: 0 }
    return hash % 8 === 0 && params.get('alive') !== '1'
      ? { delay: 0 }
      : { delay: 20 + ((hash * 7) % 160) }
  },
  'plugin:mihomo|unfixed_proxy': () => null,
  'plugin:mihomo|select_node_for_group': ({ groupName, node }) => {
    if (groupName === 'OrigamiVPN') selected = node
    groupNow[groupName] = node
    return null
  },
  // The one path every server switch takes; `?switch=fail` makes it fail, to see the error notice.
  switch_proxy_node: ({ groupName, proxyName }) => {
    if (params.get('switch') === 'fail') throw new Error('mock switch failed')
    if (groupName === 'OrigamiVPN') selected = proxyName
    groupNow[groupName] = proxyName
    return null
  },
  'plugin:mihomo|get_base_config': () => ({
    mode: params.get('core') ?? 'rule',
    'mixed-port': 7897,
    mixedPort: 7897,
  }),
  // `?nocore=1`: the core does not answer.
  'plugin:mihomo|get_version': () => {
    if (params.get('nocore') === '1') throw new Error('no core')
    return { meta: true, version: 'v1.19.0' }
  },
  // `?link=down|noInternet`; read from `params`, since preview.ts drops the query from the URL.
  origami_get_link_state: () => params.get('link') ?? 'ok',
  // clock=ahead / clock=behind opens with the wrong-clock warning on the home screen.
  origami_get_clock_skew: () => params.get('clock'),
  origami_refresh_usage: () => false,
  origami_take_new_subscription: () => params.get('newsub'),
  // `?foreign=free-vpn.example`: a link to someone else's server was opened.
  origami_get_foreign_link: () => params.get('foreign'),
  origami_answer_foreign_link: () => null,
  origami_take_turned_off_at_start: () => params.get('turnedoff') === '1',
  // `?ai=1&bypass=1`: another program keeps taking our script out of the system.
  origami_get_ai_way: () => {
    if (params.get('bypass') === '1') return 'bypassed'
    const isShut =
      params.get('core') === 'direct' || params.get('link') === 'noServers'
    return isShut ? 'closed' : 'through'
  },
  // `?notice=settingsLost`: the start found a damaged settings file.
  origami_take_start_notices: () => params.getAll('notice'),
  origami_open_support_chat: () => null,
  origami_game_titles: ({ paths }) =>
    Object.fromEntries(
      (paths as string[]).flatMap((path) =>
        /\\wow\.exe$/i.test(path)
          ? [[path, 'World of Warcraft']]
          : /tarkov/i.test(path)
            ? [[path, 'Escape from Tarkov']]
            : [],
      ),
    ),
  origami_program_publishers: ({ paths }) =>
    Object.fromEntries(
      (paths as string[])
        .filter((path) => /My Game|Some Launcher/.test(path))
        .map((path) => [path, 'Some Studio']),
    ),
  // `?nodns=1`: every other silent server has an address that does not resolve.
  origami_unresolved_servers: ({ names }) =>
    params.get('nodns') === '1'
      ? (names as string[]).filter((_, i) => i % 2 === 0)
      : [],
  // Expert tabs: a few rules and live connections, so the stock pages have something to show.
  'plugin:mihomo|get_rules': () => ({ rules: MOCK_RULES }),
  // noconn=1: no open connections, for the empty Programs tab.
  'plugin:mihomo|get_connections': () => ({
    downloadTotal: 182_000_000,
    uploadTotal: 9_400_000,
    connections: params.get('noconn') === '1' ? [] : mockConnections(),
  }),
  'plugin:mihomo|close_connection': () => null,
  'plugin:mihomo|ws_connections': ({ onMessage }) => {
    const send = () =>
      onMessage?.onmessage?.({
        downloadTotal: 182_000_000,
        uploadTotal: 9_400_000,
        connections: mockConnections(),
      })
    setTimeout(send, 50)
    setInterval(send, 1000)
    return 1
  },
  // Above the app's own 1.0.0, or the sidebar never offers the update in the preview.
  'plugin:app|version': () => '1.0.0',
  // `?update=changed`: a newer release came out while the dialog was open, so the install
  // reports a changed offer and the next check returns it.
  install_update: () => {
    if (params.get('update') !== 'changed') return 'installed'
    updateChanged = true
    return 'update_changed'
  },
  'plugin:updater|check': () =>
    params.get('update') === 'changed'
      ? {
          rid: 1,
          currentVersion: '1.0.0',
          version: updateChanged ? '1.0.2' : '1.0.1',
          date: '2026-11-08',
          body: updateChanged
            ? 'Что нового в 1.0.2:\n\n- Вторая версия, вышла пока окно было открыто.'
            : 'Что нового в 1.0.1:\n\n- Первая версия.',
          rawJson: {},
        }
      : params.get('update') === '1'
        ? {
            rid: 1,
            currentVersion: '1.0.0',
            version: '1.0.1',
            date: '2026-11-05',
            // The real text arrives from latest.json (.github/release-notes/<tag>.md).
            body: 'Что нового в 1.0.1:\n\n- Через полминуты после запуска программа сама проверяет, идёт ли трафик через VPN, и при необходимости переподключает его.\n- В окне обновления теперь виден список изменений.\n\nЕсли что-то не работает, нажмите "Скопировать диагностику для поддержки" на главном экране и пришлите мне.',
            rawJson: {},
          }
        : null,
  'plugin:app|name': () => 'OrigamiVPN',
  'plugin:os|platform': () => 'windows',
  'plugin:event|listen': () => Math.floor(Math.random() * 1e6),
  'plugin:event|unlisten': () => null,
  'plugin:window|theme': () => theme,
  'plugin:window|is_decorated': () => params.get('frame') === '1',
  'plugin:window|is_maximized': () => false,
  'plugin:clipboard-manager|write_text': (args) => {
    console.info('[mock] clipboard', JSON.stringify(args))
    return null
  },
  'plugin:notification|notify': ({ options }) => {
    console.info('[mock] system notification', options.title, options.body)
    return null
  },
  'plugin:clipboard-manager|read_text': () =>
    'https://sub.origamivpn.pro/AbCdEf123456',
}

const seen = new Set<string>()

mockWindows('main')
mockIPC((cmd, args) => {
  const handler = handlers[cmd]
  if (handler) return handler(args as any)
  if (!seen.has(cmd)) {
    seen.add(cmd)
    console.debug('[mock] unhandled', cmd, args)
  }
  return null
})
