import type { TranslationKey } from '@/types/generated/i18n-keys'

const detailOf = (error: unknown): string => {
  if (typeof error === 'string') return error
  if (error && typeof error === 'object') {
    const candidate = error as { detail?: unknown; message?: unknown }
    if (typeof candidate.detail === 'string') return candidate.detail
    if (typeof candidate.message === 'string') return candidate.message
  }
  return String(error ?? '')
}

/** Plain-language reason for a failed subscription download, or null when it is not recognised. */
export const explainSubscriptionError = (
  error: unknown,
): TranslationKey | null => {
  const text = detailOf(error).toLowerCase()
  // Set by the client when the panel marks the answer as over the device limit (prfitem.rs).
  if (text.includes('subscription device limit reached'))
    return 'origami.errors.deviceLimit'
  if (text.includes('subscription refused this device'))
    return 'origami.errors.deviceRefused'

  // The update came but the core did not take it, so the old one goes on (feat/subscription.rs).
  if (text.includes('subscription rejected, the previous one is kept'))
    return 'origami.notices.profileKept'

  const status = /status (\d{3})/.exec(text)?.[1]

  if (status === '404') return 'origami.errors.notFound'
  if (status === '401' || status === '403') return 'origami.errors.forbidden'
  if (status === '429') return 'origami.errors.tooMany'
  if (status?.startsWith('5')) return 'origami.errors.server'
  if (text.includes('tls 1.0/1.1')) return null
  if (
    text.includes('invalid yaml') ||
    text.includes('does not contain `proxies`')
  ) {
    return 'origami.errors.badFormat'
  }
  if (
    /timed out|timeout|dns|error sending request|connection|connect|network|unreachable/.test(
      text,
    )
  ) {
    return 'origami.errors.network'
  }
  return null
}

export interface UpdateFailure {
  names: string[]
  reason: TranslationKey | null
  /** The error itself when its reason is not recognised. */
  detail?: string
}

/** Several updates at once: every reason once, with the names of the subscriptions it is about. */
export const updateFailures = (
  failed: { name: string; error: unknown }[],
): UpdateFailure[] => {
  const byReason = new Map<string, UpdateFailure>()
  for (const { name, error } of failed) {
    const reason = explainSubscriptionError(error)
    const key = reason ?? detailOf(error)
    const known = byReason.get(key)
    if (known) known.names.push(name)
    else {
      byReason.set(key, {
        names: [name],
        reason,
        ...(reason ? {} : { detail: key }),
      })
    }
  }
  return [...byReason.values()]
}
