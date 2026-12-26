// Simple mode: one country for everything but Russian sites. The sides come from the subscription
// itself: a group whose first member is the Auto group is a VPN group in any mode; one that starts
// with Direct (games, music, other sites) goes through the VPN only while simple mode is on and then
// returns to what it was. So a new group in the template finds its side by itself; only the Russian
// group is told by its name. The own rules group follows the VPN groups.

import type { IOrigamiRoute } from '@/services/bindings'
import { resolveMember, type ProxyViewV1 } from '@/types/proxy-view'

import { OWN_GROUP } from '../routes/routes'

import {
  fastestVariant,
  groupCountries,
  parseServerName,
  type CountryOption,
} from './model'
import { hasCountryChoice } from './route'
import { serviceIconKey } from './service-names'
import {
  AUTO_TYPES,
  buildServices,
  serverOptions,
  type Service,
} from './services'

export interface SimpleSplit {
  /** Groups that go through the VPN, in the subscription's order; the first one leads. */
  vpn: Service[]
  /** Games, music, Google, other sites: direct by default, through the VPN in simple mode. */
  rest: Service[]
  /** Russian sites, and groups with no way through the VPN. Simple mode leaves them alone. */
  direct: Service[]
  /** "⭐ Свои правила": it takes the country of the VPN groups, or Auto when it has one. */
  own?: Service
}

const startsWithAuto = (view: ProxyViewV1, service: Service) => {
  const first = service.group.members[0]
  if (!first) return false
  const member = resolveMember(view, first)
  return member.kind === 'group' && AUTO_TYPES.has(member.group.type)
}

const isRussian = (service: Service) =>
  service.group.name.includes('🇷🇺') ||
  serviceIconKey(service.group.name) === 'russia'

export const splitServices = (
  view: ProxyViewV1,
  services: Service[] = buildServices(view),
): SimpleSplit => {
  const split: SimpleSplit = { vpn: [], rest: [], direct: [] }
  for (const service of services) {
    if (service.group.name === OWN_GROUP) split.own = service
    else if (startsWithAuto(view, service)) split.vpn.push(service)
    else if (!isRussian(service) && (service.auto || service.servers.length))
      split.rest.push(service)
    else split.direct.push(service)
  }
  return split
}

const goesDirect = (service: Service) =>
  service.direct !== undefined &&
  (service.group.now ?? service.group.members[0]?.name) === service.direct.name

/**
 * What goes which way right now, for the lists on Home and the Servers tab. A group the subscription
 * ties to one country is left out: it does not go through the country chosen here. Own rules are
 * listed only when one of them goes through the VPN.
 */
export const trafficFlow = (split: SimpleSplit, routes: IOrigamiRoute[]) => {
  const ownViaVpn = routes.some((route) => route.via === 'vpn')
  const all = [
    ...split.vpn,
    ...split.rest,
    ...(split.own && ownViaVpn ? [split.own] : []),
    ...split.direct,
  ]
  return {
    vpn: all.filter(
      (service) => !goesDirect(service) && hasCountryChoice(service),
    ),
    direct: all.filter(goesDirect),
  }
}

// Through Russia blocked sites do not open, and the game servers are for the Games group.
const NOT_FOR_SIMPLE = /\u{1F1F7}\u{1F1FA}|🎮/u

/** The countries simple mode offers, in the template's order. */
export const simpleCountries = (leader: Service): CountryOption[] =>
  groupCountries(serverOptions(leader)).filter(
    (country) => !NOT_FOR_SIMPLE.test(country.base),
  )

/** The chosen country left the subscription, so everything goes Auto. */
export const countryGone = (leader: Service, chosen: string) => {
  const countries = simpleCountries(leader)
  return (
    chosen !== '' &&
    countries.length > 0 &&
    !countries.some((country) => country.base === chosen)
  )
}

/** No variant of the country answered the last check. */
export const isSilent = (country: CountryOption) =>
  country.variants.every((option) => option.delay === null)

export interface SimpleMove {
  group: string
  fixed: string | null
  to: string
}

const has = (service: Service, name: string) =>
  service.group.members.some((member) => member.name === name)

/**
 * What to change so everything but Russian sites goes the simple mode's way: Auto, or one server of
 * the chosen country. Inside a country the leading group keeps the variant it is on (automatic switching moves
 * it), and the others follow it. A country gone from the subscription counts as Auto.
 */
export const simpleMoves = (
  view: ProxyViewV1,
  country: string,
  split: SimpleSplit = splitServices(view),
): SimpleMove[] => {
  const leader = split.vpn[0]
  if (!leader) return []
  const moves: SimpleMove[] = []
  const move = (service: Service, to: string | undefined) => {
    if (!to || service.group.now === to || !has(service, to)) return
    moves.push({
      group: service.group.name,
      fixed: service.group.fixed ?? null,
      to,
    })
  }

  const option = country
    ? simpleCountries(leader).find((item) => item.base === country)
    : undefined
  if (!option) {
    for (const service of [...split.vpn, ...split.rest]) {
      move(service, service.auto?.name)
    }
    // The own rules group goes on Auto too when the template gives it one. An older template gave
    // it servers only: then it takes the server Auto uses now.
    if (split.own) {
      move(split.own, split.own.auto?.name ?? leader.auto?.now ?? undefined)
    }
    return moves
  }

  const now = leader.group.now
  const target = option.variants.some((item) => item.name === now)
    ? (now as string)
    : fastestVariant(option).name
  for (const service of [...split.vpn, ...(split.own ? [split.own] : [])]) {
    move(service, target)
  }
  // A group without this server still goes through the VPN, by Auto.
  for (const service of split.rest) {
    move(service, has(service, target) ? target : service.auto?.name)
  }
  return moves
}

/** The groups as simple mode left them: nothing more to move for this country. */
export interface SimpleSettled {
  country: string
  nows: Record<string, string | null | undefined>
}

const allOf = (split: SimpleSplit) => [
  ...split.vpn,
  ...split.rest,
  ...(split.own ? [split.own] : []),
]

export const settle = (split: SimpleSplit, country: string): SimpleSettled => ({
  country,
  nows: Object.fromEntries(
    allOf(split).map((service) => [service.group.name, service.group.now]),
  ),
})

/**
 * The group a person moved past simple mode, in the tray or on the Groups tab, or null. It is the
 * only one that changed since everything was in place, and the server it was on is still there: a
 * new country, a subscription update and a restarted core look different.
 */
export const changedElsewhere = (
  settled: SimpleSettled | null,
  split: SimpleSplit,
  country: string,
  moves: SimpleMove[],
): string | null => {
  if (settled?.country !== country) return null
  const changed = allOf(split).filter(
    ({ group }) =>
      group.name in settled.nows && settled.nows[group.name] !== group.now,
  )
  if (changed.length !== 1) return null
  const { name } = changed[0].group
  const was = settled.nows[name]
  return was &&
    has(changed[0], was) &&
    moves.some((move) => move.group === name)
    ? name
    : null
}

/** What the groups of `rest` were on before simple mode moved them: group name -> member name. */
export type SimpleBefore = Record<string, string>

/** Adds the group of this move, unless it is a VPN group or is remembered already. */
export const rememberBefore = (
  split: SimpleSplit,
  before: SimpleBefore,
  move: SimpleMove,
): SimpleBefore => {
  const service = split.rest.find((item) => item.group.name === move.group)
  const was = service?.group.now ?? service?.direct?.name
  if (!was || move.group in before) return before
  return { ...before, [move.group]: was }
}

/** Simple mode is off: the groups it took through the VPN go back to what they were on. */
export const returnMoves = (
  split: SimpleSplit,
  before: SimpleBefore,
): { moves: SimpleMove[]; done: string[] } => {
  const moves: SimpleMove[] = []
  const done: string[] = []
  for (const service of split.rest) {
    const { name, now, fixed } = service.group
    if (!(name in before)) continue
    // The server it was on may be gone from the subscription.
    const to = has(service, before[name]) ? before[name] : service.direct?.name
    if (!to || to === now) done.push(name)
    else moves.push({ group: name, fixed: fixed ?? null, to })
  }
  return { moves, done }
}

// Direct is where these groups start, so only another choice was made by hand.
const pickedByHand = (split: SimpleSplit) =>
  split.rest.filter((service) => service.direct && !goesDirect(service))

export interface SimpleStart {
  simple: boolean
  country: string
}

/**
 * The first start with simple mode: it is on when nobody changed a group by hand, that is all the
 * VPN groups go Auto or all go through one server; otherwise the groups stay as they were set.
 */
export const initialSimple = (
  view: ProxyViewV1,
  split: SimpleSplit = splitServices(view),
): SimpleStart | null => {
  if (split.vpn.length === 0) return null
  const nows = [...split.vpn, ...pickedByHand(split)].map((service) =>
    service.auto && service.group.now === service.auto.name
      ? ''
      : (service.group.now ?? ''),
  )
  if (nows.every((now) => now === '')) return { simple: true, country: '' }
  const first = nows[0]
  if (first && nows.every((now) => now === first)) {
    return { simple: true, country: parseServerName(first).base }
  }
  return { simple: false, country: '' }
}

export interface SimpleRow {
  service: Service
  /** '' for Auto, otherwise the country base, e.g. "🇫🇮 Финляндия". */
  country: string
}

/** How the groups that go through the VPN go now, to show what simple mode would reset. */
export const vpnRows = (split: SimpleSplit): SimpleRow[] =>
  [...split.vpn, ...pickedByHand(split)].map((service) => ({
    service,
    country:
      !service.group.now ||
      (service.auto && service.group.now === service.auto.name)
        ? ''
        : parseServerName(service.group.now).base,
  }))

const hasCountry = (service: Service, base: string) =>
  groupCountries(serverOptions(service)).some((item) => item.base === base)

/**
 * The one way these groups already go ('' is Auto), or null when they differ. A group without a
 * server of that country is on Auto because simple mode put it there. `returning` are the groups
 * still on their way back after simple mode.
 */
export const agreedCountry = (
  split: SimpleSplit,
  returning: string[] = [],
): string | null => {
  const rows = vpnRows(split).filter(
    (row) => !returning.includes(row.service.group.name),
  )
  const country = rows.find((row) => row.country !== '')?.country ?? ''
  return rows.every(
    (row) =>
      row.country === country ||
      (row.country === '' && !hasCountry(row.service, country)),
  )
    ? country
    : null
}

/** True when these groups already go one way, so simple mode resets nobody's choice. */
export const vpnAgree = (split: SimpleSplit) => agreedCountry(split) !== null
