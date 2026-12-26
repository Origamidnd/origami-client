import {
  Button,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
} from '@mui/material'
import { useTranslation } from 'react-i18next'

interface Props {
  open: boolean
  onStay: () => void
  onLeave: () => void
}

/** Asked over a report that is not sent yet, when it is about to close. */
export const LeaveQuestion = ({ open, onStay, onLeave }: Props) => {
  const { t } = useTranslation()
  return (
    <Dialog open={open} onClose={onStay} maxWidth="xs" className="o-rep">
      <DialogTitle>{t('origami.report.leaveTitle')}</DialogTitle>
      <DialogContent>
        <p>{t('origami.report.leaveText')}</p>
      </DialogContent>
      <DialogActions>
        <Button variant="outlined" onClick={onLeave}>
          {t('origami.report.leaveClose')}
        </Button>
        <Button variant="contained" autoFocus onClick={onStay}>
          {t('origami.report.leaveStay')}
        </Button>
      </DialogActions>
    </Dialog>
  )
}
