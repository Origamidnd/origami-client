import { useEffect, useRef, useSyncExternalStore } from 'react'

import { useProxySelection } from '@/hooks/use-proxy-selection'
import { useVerge } from '@/hooks/use-verge'
import { useAppRefreshers, useProxiesData } from '@/providers/app-data-context'
import delayManager from '@/services/delay'
import { showNotice } from '@/services/notice-service'
import type { ProxyGroupView } from '@/types/proxy-view'
import { DEFAULT_DELAY_TIMEOUT } from '@/utils/delay'

import {
  groupCountries,
  PLAIN_VARIANT,
  serviceTitle,
  variantToSwitch,
  type CountryOption,
  type ServerOption,
} from './model'
import {
  buildServices,
  CHECK_KEY,
  memberName,
  serverOptions,
  type Service,
} from './services'

// Where the user picked a variant by hand, as "service<tab>country"; automatic switching leaves
// it alone there. Entries of older versions hold the country only and count for every service.
const STORAGE_KEY = 'origami.variantPinned'
// Set once the choices made before automatic switching existed have been pinned.
const PINNED_EXISTING_KEY = 'origami.variantPinnedExisting'
const WATCH_EVERY_MS = 10 * 60 * 1000
const FIRST_WATCH_MS = 60 * 1000
// The server in use missed a check while another variant of its country answers: look again at once,
// but not more often than this, so a server that comes and goes does not cause a stream of checks.
const SILENT_RECHECK_MS = 2 * 1000
const SILENT_RECHECK_GAP_MS = 60 * 1000

const listeners = new Set<() => void>()

const read = (): ReadonlySet<string> => {
  try {
    const value = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '[]')
    return new Set(Array.isArray(value) ? value : [])
  } catch {
    return new Set()
  }
}

let pinned = read()

const write = (next: ReadonlySet<string>) => {
  pinned = next
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify([...next]))
  } catch {
    // Without storage the choice lasts for this session only.
  }
  listeners.forEach((listener) => listener())
}

const pinKey = (service: string, country: string) => `${service}\t${country}`

export const isVariantPinned = (
  pins: ReadonlySet<string>,
  service: string,
  country: string,
) => pins.has(pinKey(service, country)) || pins.has(country)

export const setVariantPinned = (
  service: string,
  country: string,
  value: boolean,
) => {
  if (isVariantPinned(pinned, service, country) === value) return
  const next = new Set(pinned)
  if (value) next.add(pinKey(service, country))
  else {
    next.delete(pinKey(service, country))
    next.delete(country)
  }
  write(next)
}

const subscribe = (listener: () => void) => {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

// In simple mode only the leading VPN group switches variants, by itself and whatever was pinned
// before; the other groups follow it (simple-mode.ts). null outside simple mode.
let simpleLeader: string | null = null

export const setSimpleLeader = (name: string | null) => {
  simpleLeader = name
}

const watched = (service: Service, country: CountryOption) =>
  simpleLeader === null
    ? !isVariantPinned(pinned, service.group.name, country.base)
    : service.group.name === simpleLeader

export const usePinnedVariants = () =>
  useSyncExternalStore(
    subscribe,
    () => pinned,
    () => pinned,
  )

export interface VariantSwitch {
  group: ProxyGroupView
  country: CountryOption
  to: ServerOption
}

/** The country now chosen in a service, when it has several variants. */
export const chosenCountry = (service: Service) => {
  const now = service.group.now
  if (!now) return undefined
  return groupCountries(serverOptions(service)).find(
    (country) =>
      country.variants.length > 1 &&
      country.variants.some((option) => option.name === now),
  )
}

/**
 * Before 0.1.5 a variant could only be picked by hand (for example Hysteria2 for games), so on
 * the first start with automatic switching every variant chosen at that moment is pinned.
 * Countries picked later with a click on the country switch automatically.
 */
export const pinExistingChoicesOnce = (services: Service[]) => {
  try {
    if (localStorage.getItem(PINNED_EXISTING_KEY)) return
    localStorage.setItem(PINNED_EXISTING_KEY, '1')
  } catch {
    return
  }
  const next = new Set(pinned)
  for (const service of services) {
    const country = chosenCountry(service)
    if (country) next.add(pinKey(service.group.name, country.base))
  }
  if (next.size !== pinned.size) write(next)
}

/**
 * A pin used to cover a country in every service. It goes to the services on that country now; one
 * for a country nobody uses at the moment waits as it is.
 */
export const movePinsToServices = (services: Service[]) => {
  const next = new Set(pinned)
  for (const service of services) {
    const country = chosenCountry(service)
    if (country && pinned.has(country.base)) {
      next.delete(country.base)
      next.add(pinKey(service.group.name, country.base))
    }
  }
  if ([...next].some((pin) => !pinned.has(pin))) write(next)
}

/** Moves to make in every service whose country still switches automatically. */
export const pendingSwitches = (services: Service[]): VariantSwitch[] =>
  services.flatMap((service) => {
    const country = chosenCountry(service)
    if (!country || !watched(service, country) || !service.group.now) return []
    const to = variantToSwitch(country, service.group.now)
    return to ? [{ group: service.group, country, to }] : []
  })

/**
 * Whether the chosen country may still answer through another variant this app can move to: one that
 * answered, is being measured or was never measured.
 */
export const hasOtherWay = (service: Service) => {
  const country = chosenCountry(service)
  return (
    country !== undefined &&
    watched(service, country) &&
    country.variants.some(
      (option) => option.name !== service.group.now && option.delay !== null,
    )
  )
}

const wentSilent = (country: CountryOption, name?: string) =>
  country.variants.some(
    (option) => option.name === name && option.delay === null,
  )

/** The server in use missed its last check, and its country is worth another look right away. */
export const needsRecheck = (service: Service) => {
  const country = chosenCountry(service)
  return (
    country !== undefined &&
    wentSilent(country, service.group.now) &&
    hasOtherWay(service)
  )
}

/** How long to wait before checking a silent server again, given when the last check started. */
export const silentRecheckDelay = (lastRunAt: number, now: number) =>
  Math.max(SILENT_RECHECK_MS, lastRunAt + SILENT_RECHECK_GAP_MS - now)

/**
 * Moves that a second measurement repeats. One sample can be a ping spike or a lost probe, and a
 * switch closes every connection of the group, so a move needs the same answer twice.
 */
export const confirmedSwitches = (
  first: VariantSwitch[],
  second: VariantSwitch[],
): VariantSwitch[] =>
  second.filter((move) =>
    first.some(
      (earlier) =>
        earlier.group.name === move.group.name &&
        earlier.to.name === move.to.name,
    ),
  )

/** Without the services whose server changed since: the person picked another one meanwhile. */
export const stillCurrent = (
  moves: VariantSwitch[],
  services: Service[],
): VariantSwitch[] =>
  moves.filter((move) =>
    services.some(
      ({ group }) =>
        group.name === move.group.name && group.now === move.group.now,
    ),
  )

export const switchLabel = (move: VariantSwitch) =>
  move.to.variant === PLAIN_VARIANT
    ? move.country.base
    : `${move.country.base}, ${move.to.variant}`

type Members = Service['servers']

/**
 * Measures these servers and finds the moves worth making. Both ends of every move are measured
 * once more, and only a move the second answer repeats counts. `measure` returns the services as
 * they are after it, or null to stop.
 */
export const findSwitches = async (
  members: Members,
  measure: (list: Members) => Promise<Service[] | null>,
): Promise<VariantSwitch[]> => {
  const services = await measure(members)
  const first = services ? pendingSwitches(services) : []
  if (first.length === 0) return []
  const ends = new Set(
    first.flatMap((move) => [move.group.now ?? '', move.to.name]),
  )
  const again = await measure(
    members.filter((member) => ends.has(memberName(member))),
  )
  return again
    ? confirmedSwitches(stillCurrent(first, again), pendingSwitches(again))
    : []
}

const switchNotice = (move: VariantSwitch, ok: boolean) => {
  const left = wentSilent(move.country, move.group.now)
  if (simpleLeader !== null) {
    if (!ok) return 'origami.simple.variantFailed'
    return left
      ? 'origami.simple.variantLeft'
      : 'origami.simple.variantSwitched'
  }
  if (!ok) return 'origami.servers.autoVariantFailed'
  return left
    ? 'origami.servers.autoVariantLeft'
    : 'origami.servers.autoVariantSwitched'
}

/** Makes the moves one by one and tells about each once the core has answered. */
export const applyMoves = async (
  moves: VariantSwitch[],
  change: (group: ProxyGroupView, to: string) => Promise<boolean>,
  say: (key: string, params: Record<string, string>, ok: boolean) => void,
) => {
  for (const move of moves) {
    const ok = await change(move.group, move.to.name)
    say(
      switchNotice(move, ok),
      {
        service: serviceTitle(move.group.name).title,
        server: switchLabel(move),
      },
      ok,
    )
  }
}

export const useApplySwitches = () => {
  const { refreshProxy } = useAppRefreshers()
  const { changeProxy } = useProxySelection({
    onSuccess: () => void refreshProxy(),
    onError: () => void refreshProxy(),
  })
  return (moves: VariantSwitch[]) =>
    applyMoves(
      moves,
      (group, to) => changeProxy(group.name, to, group.fixed),
      (key, params, ok) =>
        ok ? showNotice.info(key, params) : showNotice.warning(key, params),
    )
}

/**
 * Background check for the countries people actually use: every few minutes it pings only
 * their variants and moves to a clearly better one. Mounted once, in the sidebar.
 */
export const useAutoVariantWatch = () => {
  const { proxyView } = useProxiesData()
  const { refreshProxy } = useAppRefreshers()
  const { verge } = useVerge()
  const apply = useApplySwitches()
  const latestRef = useRef({ proxyView, apply, refreshProxy, verge })
  latestRef.current = { proxyView, apply, refreshProxy, verge }
  const runRef = useRef<() => void>(() => {})
  const lastRunRef = useRef(0)
  const recheckRef = useRef<ReturnType<typeof setTimeout>>(undefined)

  useEffect(() => {
    if (!proxyView) return
    const services = buildServices(proxyView)
    pinExistingChoicesOnce(services)
    movePinsToServices(services)
  }, [proxyView])

  // Armed once and left to fire: the proxies refresh more often than the gap between two checks.
  useEffect(() => {
    if (recheckRef.current || !proxyView) return
    if (!buildServices(proxyView).some(needsRecheck)) return
    recheckRef.current = setTimeout(
      () => {
        recheckRef.current = undefined
        runRef.current()
      },
      silentRecheckDelay(lastRunRef.current, Date.now()),
    )
  }, [proxyView])

  useEffect(
    () => () => {
      clearTimeout(recheckRef.current)
      recheckRef.current = undefined
    },
    [],
  )

  useEffect(() => {
    let stopped = false
    let busy = false
    const check = async () => {
      const { proxyView: view, verge: settings } = latestRef.current
      if (!view) return
      const services = buildServices(view)
      const seen = new Set<string>()
      const members = services.flatMap((service) => {
        const country = chosenCountry(service)
        if (!country || !watched(service, country)) return []
        const names = new Set(country.variants.map((option) => option.name))
        return service.servers.filter((member) => {
          const name = memberName(member)
          if (!names.has(name) || seen.has(name)) return false
          seen.add(name)
          return true
        })
      })
      if (members.length === 0) return
      const timeout = settings?.default_latency_timeout || DEFAULT_DELAY_TIMEOUT
      const moves = await findSwitches(members, async (list) => {
        await delayManager.checkListDelay(list, CHECK_KEY, timeout)
        if (stopped) return null
        const { data } = await latestRef.current.refreshProxy()
        return stopped ? null : buildServices(data ?? view)
      })
      await latestRef.current.apply(moves)
    }
    const run = async () => {
      if (busy) return
      busy = true
      lastRunRef.current = Date.now()
      try {
        await check()
      } finally {
        busy = false
      }
    }
    runRef.current = () => void run()
    const first = setTimeout(() => void run(), FIRST_WATCH_MS)
    const every = setInterval(() => void run(), WATCH_EVERY_MS)
    return () => {
      stopped = true
      clearTimeout(first)
      clearInterval(every)
    }
  }, [])
}
