import { useEffect, useMemo, useRef } from 'react'

import { useProxySelection } from '@/hooks/use-proxy-selection'
import { useVerge } from '@/hooks/use-verge'
import { useAppRefreshers, useProxiesData } from '@/providers/app-data-context'

import { setSimpleLeader } from './servers/auto-variant'
import {
  initialSimple,
  simpleMoves,
  splitServices,
  type SimpleMove,
} from './servers/simple'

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

// The same moves again this soon mean the core did not take them; trying in a loop would only
// close connections over and over.
const RETRY_AFTER_MS = 30 * 1000

const movesKey = (moves: SimpleMove[]) =>
  moves.map((move) => `${move.group}>${move.to}`).join('|')

/**
 * Keeps the VPN groups on the simple mode's country: after a choice, a subscription update, a core
 * reload or a variant switch of the leading group. Quietly, with a line in the log. On the first
 * start it decides whether simple mode is on. Mounted once, with the window chrome.
 */
export const useSimpleModeSync = () => {
  const { proxyView } = useProxiesData()
  const { verge, patchVerge } = useVerge()
  const { refreshProxy } = useAppRefreshers()
  const { changeProxy } = useProxySelection()
  const busyRef = useRef(false)
  const lastRef = useRef({ key: '', at: 0 })
  const decided = verge?.origami_simple_mode
  const enabled = decided === true
  const country = verge?.origami_simple_country ?? ''

  const split = useMemo(
    () => (proxyView ? splitServices(proxyView) : null),
    [proxyView],
  )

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
    if (!enabled || busyRef.current) return
    const moves = simpleMoves(proxyView, country, split)
    if (moves.length === 0) return
    const key = movesKey(moves)
    const now = Date.now()
    if (
      key === lastRef.current.key &&
      now - lastRef.current.at < RETRY_AFTER_MS
    )
      return
    lastRef.current = { key, at: now }
    busyRef.current = true
    void (async () => {
      try {
        for (const move of moves) {
          console.info(`[simple mode] ${move.group} -> ${move.to}`)
          await changeProxy(move.group, move.to, move.fixed)
        }
        await refreshProxy()
      } finally {
        busyRef.current = false
      }
    })()
  }, [
    proxyView,
    split,
    verge,
    decided,
    enabled,
    country,
    patchVerge,
    changeProxy,
    refreshProxy,
  ])
}
