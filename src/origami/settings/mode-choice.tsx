import { useTranslation } from 'react-i18next'

import { Gl } from '../ui/icons'

import { ModeResetDialog } from './mode-reset-dialog'
import { useModeSwitch } from './use-mode-switch'

interface ModeChoiceProps {
  /** One card under the other, for a narrow place such as the server frame on Home. */
  stacked?: boolean
  /** The line that says where to change it later: on the first launch and on Home. */
  note?: boolean
  /** Called once the choice is made, the reset question included. */
  onDone?: () => void
}

/** How to pick a server, as two cards. */
export const ModeChoice = ({
  stacked = false,
  note = false,
  onDone,
}: ModeChoiceProps) => {
  const { t } = useTranslation()
  const mode = useModeSwitch(onDone)

  const card = (one: boolean) => {
    const picked = mode.one === one
    const key = one ? 'one' : 'groups'
    return (
      <button
        type="button"
        role="radio"
        aria-checked={picked}
        className="a3-mode"
        onClick={() => mode.choose(one)}
      >
        <b>
          {picked && <Gl name="check" />}
          {t(`origami.simple.choice.${key}Title`)}
        </b>
        {one && (
          <span className="a3-mode__tag">
            {t('origami.simple.choice.oneTag')}
          </span>
        )}
        <span>{t(`origami.simple.choice.${key}Text`)}</span>
      </button>
    )
  }

  return (
    <>
      <div
        className={`a3-modes a3-modechoice${stacked ? ' is-one' : ''}`}
        role="radiogroup"
        aria-label={t('origami.simple.choice.section')}
      >
        {card(true)}
        {card(false)}
      </div>
      {note && (
        <p className="a3-meta a3-modechoice__note">
          {t('origami.simple.choice.note')}
        </p>
      )}
      <ModeResetDialog {...mode.question} />
    </>
  )
}
