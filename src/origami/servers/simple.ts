// Simple mode: one country for everything that goes through the VPN. Which groups that is comes
// from the subscription itself: a group whose first member is the Auto group is a VPN group, one
// that starts with Direct stays as it is. Names do not matter, so a new group in the template finds
// its side by itself. The own rules group follows the VPN groups.

import { resolveMember, type ProxyViewV1 } from '@/types/proxy-view'

import { OWN_GROUP } from '../routes/routes'

import {
  fastestVariant,
  groupCountries,
  parseServerName,
  type CountryOption,
} from './model'
import {
  AUTO_TYPES,
  buildServices,
  serverOptions,
  type Service,
} from './services'

export interface SimpleSplit {
  /** Groups that go through the VPN, in the subscription's order; the first one leads. */
  vpn: Service[]
  /** Groups that start with Direct: Russian sites, games, music. Simple mode leaves them alone. */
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

export const splitServices = (
  view: ProxyViewV1,
  services: Service[] = buildServices(view),
): SimpleSplit => {
  const split: SimpleSplit = { vpn: [], direct: [] }
  for (const service of services) {
    if (service.group.name === OWN_GROUP) split.own = service
    else if (startsWithAuto(view, service)) split.vpn.push(service)
    else split.direct.push(service)
  }
  return split
}

// Through Russia blocked sites do not open, and the game servers are for the Games group.
const NOT_FOR_SIMPLE = /\u{1F1F7}\u{1F1FA}|🎮/u

/** The countries simple mode offers, in the template's order. */
export const simpleCountries = (leader: Service): CountryOption[] =>
  groupCountries(serverOptions(leader)).filter(
    (country) => !NOT_FOR_SIMPLE.test(country.base),
  )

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
 * What to change so every VPN group goes the simple mode's way: Auto, or one server of the chosen
 * country. Inside a country the leading group keeps the variant it is on (automatic switching moves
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
    for (const service of split.vpn) move(service, service.auto?.name)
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
  return moves
}

export interface SimpleStart {
  simple: boolean
  country: string
}

/**
 * The first start with simple mode: it is on when nobody changed a VPN group by hand, that is all
 * of them go Auto or all go through one server; otherwise the groups stay as they were set.
 */
export const initialSimple = (
  view: ProxyViewV1,
  split: SimpleSplit = splitServices(view),
): SimpleStart | null => {
  if (split.vpn.length === 0) return null
  const nows = split.vpn.map((service) =>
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

/** How each VPN group goes now, to show what switching on simple mode would reset. */
export const vpnRows = (split: SimpleSplit): SimpleRow[] =>
  split.vpn.map((service) => ({
    service,
    country:
      !service.group.now ||
      (service.auto && service.group.now === service.auto.name)
        ? ''
        : parseServerName(service.group.now).base,
  }))

/** True when the VPN groups already go one way, so switching on simple mode changes nothing. */
export const vpnAgree = (split: SimpleSplit) => {
  const rows = vpnRows(split)
  return rows.every((row) => row.country === rows[0]?.country)
}
