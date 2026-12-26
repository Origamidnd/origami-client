import { useEffect, useMemo, useRef, useSyncExternalStore } from 'react'

import { useProxySelection } from '@/hooks/use-proxy-selection'
import { useVerge } from '@/hooks/use-verge'
import { useAppRefreshers, useProxiesData } from '@/providers/app-data-context'
import { showNotice } from '@/services/notice-service'

import { setSimpleLeader } from './servers/auto-variant'
import { serviceTitle } from './servers/model'
import {
  changedElsewhere,
  initialSimple,
  rememberBefore,
  returnMoves,
  settle,
  simpleMoves,
  splitServices,
  type SimpleBefore,
  type SimpleMove,
  type SimpleSettled,
} from './servers/simple'
import { createMover } from './servers/simple-mover'

// Whether people chose how to pick a server: on the first launch, or once on Home after the update
// that brought simple mode. Like the autostart offer, kept in the window's storage.
const ASKED_KEY = 'origami.simpleModeAsked'
const askedListeners = new Set<() => void>()

const readAsked = () => {
  try {
    return localStorage.getItem(ASKED_KEY) === '1'
  } catch {
    return true
  }
}

export const markModeAsked = () => {
  try {
    localStorage.setItem(ASKED_KEY, '1')
  } catch {
    // Without storage the question may come again next time.
  }
  askedListeners.forEach((listener) => listener())
}

const subscribeAsked = (listener: () => void) => {
  askedListeners.add(listener)
  return () => askedListeners.delete(listener)
}

export const useModeAsked = () =>
  useSyncExternalStore(subscribeAsked, readAsked, readAsked)

/** Simple mode and its country as kept in verge.yaml; '' is Auto. */
export const useSimpleMode = () => {
  const { verge, patchVerge } = useVerge()
  return {
    enabled: verge?.origami_simple_mode === true,
    country: verge?.origami_simple_country ?? '',
    setCountry: (country: string) =>
      patchVerge({ origami_simple_country: country }),
    setEnabled: (enabled: boolean, country?: string) =>
      patchVerge({
        origami_simple_mode: enabled,
        ...(country === undefined ? {} : { origami_simple_country: country }),
      }),
  }
}

// What games, music and other sites were on before simple mode took them through the VPN, to put
// them back when it is switched off, from whichever screen.
const BEFORE_KEY = 'origami.simpleBefore'

const readBefore = (): SimpleBefore => {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(BEFORE_KEY) ?? '{}')
    return saved && typeof saved === 'object' ? (saved as SimpleBefore) : {}
  } catch {
    return {}
  }
}

const writeBefore = (before: SimpleBefore) => {
  try {
    if (Object.keys(before).length === 0) localStorage.removeItem(BEFORE_KEY)
    else localStorage.setItem(BEFORE_KEY, JSON.stringify(before))
  } catch {
    // Without storage these groups stay where simple mode left them.
  }
}

const forgetBefore = (group: string) => {
  const { [group]: _, ...left } = readBefore()
  writeBefore(left)
}

/** Groups on their way back to what they were on before simple mode. */
export const returningGroups = () => Object.keys(readBefore())

/**
 * Keeps everything but Russian sites on the simple mode's country: after a choice, a subscription
 * update, a core reload or a variant switch of the leading group. Once it is off, returns the groups
 * that are direct by default. Quietly, with a line in the log. On the first start it decides whether
 * simple mode is on. Mounted once, with the window chrome.
 */
export const useSimpleModeSync = () => {
  const { proxyView } = useProxiesData()
  const { verge, patchVerge } = useVerge()
  const { refreshProxy } = useAppRefreshers()
  const { changeProxy } = useProxySelection()
  const asked = useModeAsked()
  const decided = verge?.origami_simple_mode
  const enabled = decided === true
  const country = verge?.origami_simple_country ?? ''

  const split = useMemo(
    () => (proxyView ? splitServices(proxyView) : null),
    [proxyView],
  )

  const latestRef = useRef({
    proxyView,
    decided,
    asked,
    country,
    refreshProxy,
    changeProxy,
  })
  latestRef.current = {
    proxyView,
    decided,
    asked,
    country,
    refreshProxy,
    changeProxy,
  }
  const moverRef = useRef<ReturnType<typeof createMover>>(undefined)

  useEffect(() => {
    let settled: SimpleSettled | null = null
    // The group a person has just moved past simple mode, to say why it goes back.
    let elsewhere: string | null = null
    const plan = (): SimpleMove[] => {
      const { proxyView: view, decided: on, ...now } = latestRef.current
      if (!view || typeof on !== 'boolean') return []
      const groups = splitServices(view)
      if (!on) {
        settled = null
        const back = returnMoves(groups, readBefore())
        back.done.forEach(forgetBefore)
        return back.moves
      }
      // Until people answered how to pick a server, direct groups stay direct: an update must not
      // send games through the VPN by itself.
      const taken = now.asked ? groups : { ...groups, rest: [] }
      const moves = simpleMoves(view, now.country, taken)
      if (moves.length === 0) {
        settled = settle(taken, now.country)
        elsewhere = null
      } else {
        elsewhere = changedElsewhere(settled, taken, now.country, moves)
      }
      return moves
    }
    const mover = createMover({
      plan,
      choice: () => {
        const { decided: on, country: to, asked: free } = latestRef.current
        return JSON.stringify([on, to, free])
      },
      apply: async (move) => {
        const { proxyView: view, decided: on } = latestRef.current
        console.info(`[simple mode] ${move.group} -> ${move.to}`)
        if (on && view) {
          writeBefore(rememberBefore(splitServices(view), readBefore(), move))
        }
        const ok = await latestRef.current.changeProxy(
          move.group,
          move.to,
          move.fixed,
        )
        if (ok && !on) forgetBefore(move.group)
        if (ok && on && move.group === elsewhere) {
          showNotice.info(
            'origami.simple.keptOne',
            { service: serviceTitle(move.group).title },
            10000,
          )
        }
        return ok
      },
      refresh: async () => {
        const { data } = await latestRef.current.refreshProxy()
        if (data) latestRef.current.proxyView = data
      },
      failed: (moves) =>
        showNotice.warning('origami.simple.moveFailed', {
          names: moves.map((move) => serviceTitle(move.group).title).join(', '),
        }),
    })
    moverRef.current = mover
    return () => mover.stop()
  }, [])

  useEffect(() => {
    setSimpleLeader(enabled ? (split?.vpn[0]?.group.name ?? null) : null)
  }, [enabled, split])

  useEffect(() => {
    if (!proxyView || !split || !verge) return
    if (decided === null || decided === undefined) {
      const start = initialSimple(proxyView, split)
      if (start) {
        void patchVerge({
          origami_simple_mode: start.simple,
          origami_simple_country: start.country,
        }).catch(() => {
          // Decided again on the next start.
        })
      }
      return
    }
    void moverRef.current?.wake()
  }, [proxyView, split, verge, decided, enabled, asked, country, patchVerge])
}
