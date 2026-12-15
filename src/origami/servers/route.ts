import delayManager from '@/services/delay'
import type { ProxyNodeView, ProxyViewV1 } from '@/types/proxy-view'
import { DEFAULT_DELAY_TIMEOUT } from '@/utils/delay'

import { OWN_GROUP } from '../routes/routes'

import { countryLabel } from './country'
import { fastestVariant, groupCountries, parseServerName } from './model'
import { CHECK_KEY, serverOptions, type Service } from './services'

export type ServiceRoute =
  | { kind: 'rules' | 'none' | 'direct' }
  | {
      kind: 'auto' | 'picked'
      label: string
      delay: number | null | undefined
      name?: string
    }

export const nodeByName = (view: ProxyViewV1, name: string) =>
  Object.values(view.records).find((record) => record.name === name)

/** null when the server did not answer, undefined when it was not checked yet. */
export const nodeDelay = (node: ProxyNodeView | undefined) => {
  if (!node) return undefined
  const fromCheck = delayManager.getFreshDelay(
    node.name,
    CHECK_KEY,
    node.history,
  )
  if (fromCheck > 0 && fromCheck < DEFAULT_DELAY_TIMEOUT) return fromCheck
  if (fromCheck === 0 || fromCheck >= DEFAULT_DELAY_TIMEOUT) return null
  const last = node.history.at(-1)?.delay
  return last === undefined ? undefined : last > 0 ? last : null
}

export const autoNodeOf = (view: ProxyViewV1, item: Service) =>
  item.auto?.now ? nodeByName(view, item.auto.now) : undefined

// The auto group may still point at a variant that went quiet while its country answers through
// another one; the route then shows the country's answer, like the country rows do.
export const autoDelayOf = (view: ProxyViewV1, item: Service) => {
  const node = autoNodeOf(view, item)
  const own = nodeDelay(node)
  if (own !== null || !node) return own
  const country = groupCountries(serverOptions(item)).find((option) =>
    option.variants.some((variant) => variant.name === node.name),
  )
  return country ? fastestVariant(country).delay : own
}

/** How a service goes: own rules, Direct, Auto with its country, or a country picked by hand. */
export const routeOf = (view: ProxyViewV1, item: Service): ServiceRoute => {
  const now = item.group.now
  if (item.group.name === OWN_GROUP) return { kind: 'rules' }
  if (!now) return { kind: 'none' }
  if (item.direct && now === item.direct.name) return { kind: 'direct' }
  if (item.auto && now === item.auto.name) {
    const node = autoNodeOf(view, item)
    return {
      kind: 'auto',
      label: node ? parseServerName(node.name, node.type).base : '',
      delay: autoDelayOf(view, item),
      name: node?.name,
    }
  }
  const node = nodeByName(view, now)
  return {
    kind: 'picked',
    label: parseServerName(now, node?.type).base,
    delay: nodeDelay(node),
    name: now,
  }
}

/**
 * False for a group the subscription ties to one country: no Auto, no Direct and
 * servers of a single country. Nobody picked that country, so Home does not list it as a choice.
 */
export const hasCountryChoice = (item: Service) => {
  if (item.auto || item.direct) return true
  const countries = serverOptions(item).map(({ name }) => {
    const label = countryLabel(name)
    return label.code ?? label.name
  })
  return new Set(countries).size > 1
}
