import { useLockFn } from 'ahooks'
import { useEffect, useReducer, useState } from 'react'

import { useVerge } from '@/hooks/use-verge'
import { useAppRefreshers } from '@/providers/app-data-context'
import delayManager from '@/services/delay'
import type { ProxyNodeView } from '@/types/proxy-view'
import { DEFAULT_DELAY_TIMEOUT } from '@/utils/delay'

import { readCheckedAt, RECHECK_AFTER_MS, writeCheckedAt } from './checked-at'
import { countryLabel } from './country'
import { parseServerName, serviceTitle } from './model'
import { CHECK_KEY, isServer, type Service } from './services'

/** Redraws when a check measures new numbers. */
export const useCheckUpdates = () => {
  const [, rerender] = useReducer((tick: number) => tick + 1, 0)
  useEffect(() => delayManager.addGroupListener(CHECK_KEY, rerender), [])
}

/** Measures the leading group's servers without notices, for the country list on Home. */
export const useQuietCheck = (leader: Service | undefined) => {
  const { verge } = useVerge()
  const { refreshProxy } = useAppRefreshers()
  const [checking, setChecking] = useState(false)
  const run = useLockFn(async () => {
    const servers = leader?.servers.filter(isServer) ?? []
    if (servers.length === 0) return
    setChecking(true)
    try {
      await delayManager.checkListDelay(
        servers,
        CHECK_KEY,
        verge?.default_latency_timeout || DEFAULT_DELAY_TIMEOUT,
      )
      await refreshProxy()
      writeCheckedAt(Date.now())
    } finally {
      setChecking(false)
    }
  })
  const runIfOld = () => {
    const last = readCheckedAt()
    if (!last || Date.now() - last > RECHECK_AFTER_MS) void run()
  }
  return { checking, run, runIfOld }
}

export const countryName = (base: string) => countryLabel(base).name

/** "Финляндия" for Auto's current server, read from its name. */
export const autoCountry = (node?: ProxyNodeView) =>
  node ? countryName(parseServerName(node.name, node.type).base) : null

// Russian titles read as part of a sentence in lower case; brands keep their capitals.
const inSentence = (title: string) =>
  /^[А-ЯЁ][а-яё]/.test(title) ? title[0].toLowerCase() + title.slice(1) : title

/** "заблокированные сайты, YouTube, Telegram" for the Home frame. */
export const titlesLine = (services: Service[]) =>
  services
    .map((service) => inSentence(serviceTitle(service.group.name).title))
    .join(', ')
