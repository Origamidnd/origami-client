import type { IOrigamiRoute } from '@/services/bindings'

import { isGenericName } from './linked'

export type RouteKind = 'app' | 'site'
export type RouteVia = 'direct' | 'vpn'

/** The selector "through the VPN" routes use; the core adds it (src-tauri enhance/origami_routes.rs). */
export const OWN_GROUP = '⭐ Свои правила'

/** A process name as the core reports it: the file name, without a folder. */
export const cleanProcess = (value: string) => {
  const name = (value.trim().split(/[/\\]/).pop() ?? '').trim()
  // Same as the core side (origami_routes.rs valid_field): a plain space is fine, other whitespace
  // such as a no-break space would make the rule be dropped there.
  return name && !/[,\p{Cc}]|[^\S ]/u.test(name) ? name : null
}

const IPV4 = /^(?:(?:25[0-5]|2[0-4]\d|1?\d?\d)(?:\.(?!$)|$)){4}$/
const IPV6 = /^[\da-f]*:[\da-f:.]*:[\da-f.]*$/
const NETWORK = /^[\da-f.:]+\/\d+$/i

/** The same rules the core side reads hosts by: what it drops must not look added here. */
const isHost = (host: string) => {
  try {
    return !!new URL(`http://${host}/`).hostname
  } catch {
    return false
  }
}

/**
 * `https://www.Example.com/path` -> `example.com`; `*.example.com` -> `example.com`; an address
 * stays an address. The core side (origami_routes.rs) makes the rule out of it.
 */
export const cleanDomain = (value: string) => {
  let host = value.trim().toLowerCase()
  // A rule here is for one address, not for a whole network.
  if (NETWORK.test(host)) return null
  const scheme = host.indexOf('://')
  if (scheme >= 0) host = host.slice(scheme + 3)
  host = host.split(/[/?#]/)[0] ?? ''
  host = host.slice(host.lastIndexOf('@') + 1)
  const v6 = /^\[(.+)\](?::\d+)?$/.exec(host)?.[1] ?? host
  if (IPV6.test(v6)) return isHost(`[${v6}]`) ? v6 : null
  host = host.split(':')[0] ?? ''
  // "www." would leave the bare domain and its other subdomains out of the rule.
  host = host
    .replace(/^\*\./, '')
    .replace(/^www\./, '')
    .replace(/^\.+|\.+$/g, '')
  if (/^[\d.]+$/.test(host)) return IPV4.test(host) ? host : null
  return host.includes('.') && !/[,\s\p{Cc}]/u.test(host) && isHost(host)
    ? host
    : null
}

export const cleanValue = (kind: RouteKind, value: string) =>
  kind === 'app' ? cleanProcess(value) : cleanDomain(value)

// Fields are optional in the generated type (serde defaults), so missing ones read as empty.
const sameTarget = (a: IOrigamiRoute, kind?: string, value = '') =>
  a.kind === kind && (a.value ?? '').toLowerCase() === value.toLowerCase()

/**
 * What a route is about. Many programs are called `Launcher.exe`, so for such a name the folder is
 * part of it, as in `programKey`.
 */
export const routeKey = ({ kind, value, folder }: IOrigamiRoute) =>
  [kind, value, kind === 'app' && isGenericName(value ?? '') ? folder : '']
    .map((part) => (part ?? '').toLowerCase())
    .join('|')

/** Adds a route, or changes the way of one already there for the same app or site. */
export const upsertRoute = (
  routes: IOrigamiRoute[],
  route: IOrigamiRoute,
): IOrigamiRoute[] =>
  routes.some((item) => routeKey(item) === routeKey(route))
    ? routes.map((item) => (routeKey(item) === routeKey(route) ? route : item))
    : [...routes, route]

/** Sets the way of a saved route and leaves the rest of it as it is saved now. */
export const changeRoute = (
  routes: IOrigamiRoute[],
  route: IOrigamiRoute,
  via: RouteVia,
): IOrigamiRoute[] =>
  routes.map((item) =>
    routeKey(item) === routeKey(route) ? { ...item, via } : item,
  )

export const removeRoute = (routes: IOrigamiRoute[], route: IOrigamiRoute) =>
  routes.filter((item) => routeKey(item) !== routeKey(route))

// The VPN core and this client show up in the connection list too; they are not what people mean.
const OWN_PROCESSES = /^(verge-mihomo|mihomo|clash|origamivpn|clash-verge)/i

export const isOwnProcess = (name: string) => OWN_PROCESSES.test(name)

/** Programs seen in recent connections, busiest first, without the ones already routed. */
export const recentProcesses = (
  connections: IConnectionsItem[],
  routes: IOrigamiRoute[],
  limit = 8,
) => {
  const counts = new Map<string, number>()
  for (const item of connections) {
    const name = item.metadata.process
    if (!name || OWN_PROCESSES.test(name)) continue
    counts.set(name, (counts.get(name) ?? 0) + 1)
  }
  return [...counts.entries()]
    .filter(([name]) => !routes.some((route) => sameTarget(route, 'app', name)))
    .sort((a, b) => b[1] - a[1])
    .slice(0, limit)
    .map(([name]) => name)
}
