import {
  Button,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
} from '@mui/material'
import { useEffect } from 'react'
import { useTranslation } from 'react-i18next'

import {
  answerForeignLink,
  askAboutForeignLink,
  useForeignLink,
} from './foreign-link'

/** A link leads to a server that is not ours: whether to add what is there. */
export const ForeignLinkDialog = () => {
  const { t } = useTranslation()
  const host = useForeignLink()

  // A link may have come before there was a window to hear about it.
  useEffect(() => {
    void askAboutForeignLink()
  }, [])

  if (!host) return null
  const refuse = () => void answerForeignLink(false)

  return (
    <Dialog open onClose={refuse} maxWidth="xs">
      <DialogTitle>{t('origami.foreignLink.title')}</DialogTitle>
      <DialogContent>
        <p>{t('origami.foreignLink.lead')}</p>
        <p>
          <b style={{ overflowWrap: 'anywhere' }}>{host}</b>
        </p>
        <p>{t('origami.foreignLink.body')}</p>
      </DialogContent>
      <DialogActions>
        <Button onClick={() => void answerForeignLink(true)}>
          {t('origami.foreignLink.add')}
        </Button>
        <Button variant="contained" onClick={refuse}>
          {t('origami.foreignLink.refuse')}
        </Button>
      </DialogActions>
    </Dialog>
  )
}
