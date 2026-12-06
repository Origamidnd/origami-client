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

// Countries where the user picked a variant by hand; automatic switching leaves them alone.
const STORAGE_KEY = 'origami.variantPinned'
// Set once the choices made before automatic switching existed have been pinned.
const PINNED_EXISTING_KEY = 'origami.variantPinnedExisting'
const WATCH_EVERY_MS = 10 * 60 * 1000
const FIRST_WATCH_MS = 60 * 1000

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

export const setVariantPinned = (country: string, value: boolean) => {
  if (pinned.has(country) === value) return
  const next = new Set(pinned)
  if (value) next.add(country)
  else next.delete(country)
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
    ? !pinned.has(country.base)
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
    if (country) next.add(country.base)
  }
  if (next.size !== pinned.size) write(next)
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

export const switchLabel = (move: VariantSwitch) =>
  move.to.variant === PLAIN_VARIANT
    ? move.country.base
    : `${move.country.base}, ${move.to.variant}`

/** Applies the moves through the given selector and tells the user once per move. */
export const useApplySwitches = () => {
  const { refreshProxy } = useAppRefreshers()
  const { handleProxyGroupChange } = useProxySelection({
    onSuccess: () => void refreshProxy(),
    onError: () => void refreshProxy(),
  })
  return (moves: VariantSwitch[]) => {
    for (const move of moves) {
      handleProxyGroupChange(move.group, { name: move.to.name })
      if (simpleLeader !== null) {
        showNotice.info('origami.simple.variantSwitched', {
          server: switchLabel(move),
        })
      } else {
        showNotice.info('origami.servers.autoVariantSwitched', {
          service: serviceTitle(move.group.name).title,
          server: switchLabel(move),
        })
      }
    }
  }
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

  useEffect(() => {
    if (proxyView) pinExistingChoicesOnce(buildServices(proxyView))
  }, [proxyView])

  useEffect(() => {
    let stopped = false
    const run = async () => {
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
      const measure = async (list: typeof members) => {
        await delayManager.checkListDelay(list, CHECK_KEY, timeout)
        if (stopped) return null
        await latestRef.current.refreshProxy()
        return pendingSwitches(
          buildServices(latestRef.current.proxyView ?? view),
        )
      }
      const first = await measure(members)
      if (!first || first.length === 0) return
      // Measure both ends of every move once more and switch only where the answer holds.
      const ends = new Set(
        first.flatMap((move) => [move.group.now ?? '', move.to.name]),
      )
      const second = await measure(
        members.filter((member) => ends.has(memberName(member))),
      )
      if (!second) return
      latestRef.current.apply(confirmedSwitches(first, second))
    }
    const first = setTimeout(() => void run(), FIRST_WATCH_MS)
    const every = setInterval(() => void run(), WATCH_EVERY_MS)
    return () => {
      stopped = true
      clearTimeout(first)
      clearInterval(every)
    }
  }, [])
}
