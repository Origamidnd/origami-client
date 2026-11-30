import { useTranslation } from 'react-i18next'

import { pingLevel } from '../servers/model'

import { Gl } from './icons'

/**
 * A ping in design A3: plain tabular digits in ink. Only trouble is coloured: a slow server is olive
 * with "!", no answer is red with a cross, so the meaning never rests on colour alone.
 */
export const Ping = ({
  delay,
  checking = false,
  noAddress = false,
  className,
  big = false,
}: {
  /** Milliseconds; null means no answer, undefined means not measured yet. */
  delay: number | null | undefined
  checking?: boolean
  /** The server did not answer because its address does not resolve. */
  noAddress?: boolean
  className?: string
  /** Big number with a small unit, as on the Home server frame. */
  big?: boolean
}) => {
  const { t } = useTranslation()
  const base = className ? `a3-ping ${className}` : 'a3-ping'
  if (checking) return <span className={`${base} is-none`}>…</span>
  const level = pingLevel(delay)
  if (level === 'unknown') return <span className={`${base} is-none`}>-</span>
  if (level === 'dead') {
    return (
      <span
        className={`${base} is-dead`}
        title={noAddress ? t('origami.servers.noAddressHint') : undefined}
      >
        <Gl name="cross" />
        {noAddress ? t('origami.servers.noAddress') : t('origami.ping.none')}
      </span>
    )
  }
  return (
    <span className={`${base} a3-num${level === 'slow' ? ' is-slow' : ''}`}>
      {level === 'slow' && <Gl name="bang" />}
      {big ? (
        <>
          {delay}
          <small> {t('origami.ping.unit')}</small>
        </>
      ) : (
        t('origami.ping.ms', { ms: delay })
      )}
    </span>
  )
}
