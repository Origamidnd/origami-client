import { useMemo, useState } from 'react'

import { useProxiesData } from '@/providers/app-data-context'
import { showNotice } from '@/services/notice-service'

import {
  agreedCountry,
  simpleCountries,
  splitServices,
  vpnRows,
} from '../servers/simple'
import { returningGroups, useSimpleMode } from '../simple-mode'

/**
 * Switching between one country for everything but Russian sites (simple mode) and a country for each
 * service: the cards and the title bar switch share it. Choosing one country over services that go
 * different ways asks first, with the country to reset them to; `question` goes to ModeResetDialog.
 */
export const useModeSwitch = (onDone?: () => void) => {
  const { proxyView } = useProxiesData()
  const simple = useSimpleMode()
  const [asking, setAsking] = useState(false)
  const split = useMemo(
    () => (proxyView ? splitServices(proxyView) : null),
    [proxyView],
  )

  const save = (enabled: boolean, chosen?: string) => {
    onDone?.()
    void simple
      .setEnabled(enabled, chosen)
      .catch((error) => showNotice.error(error))
  }

  const choose = (one: boolean) => {
    if (one === simple.enabled) return onDone?.()
    if (!one || !split || split.vpn.length === 0) return save(one)
    const agreed = agreedCountry(split, returningGroups())
    if (agreed !== null) return save(true, agreed)
    setAsking(true)
  }

  return {
    one: simple.enabled,
    choose,
    /** False without groups that can share a country, as in a subscription of another provider. */
    available: split !== null && split.vpn.length > 0,
    question: {
      open: asking,
      rows: split ? vpnRows(split) : [],
      countries: split?.vpn[0] ? simpleCountries(split.vpn[0]) : [],
      onClose: () => setAsking(false),
      onKeep: () => {
        setAsking(false)
        onDone?.()
      },
      onApply: (country: string) => {
        setAsking(false)
        save(true, country)
      },
    },
  }
}

export type ModeQuestion = ReturnType<typeof useModeSwitch>['question']
