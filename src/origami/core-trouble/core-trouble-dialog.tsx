import { SendRounded } from '@mui/icons-material'
import { Button, Dialog, DialogActions, DialogContent } from '@mui/material'
import { useLockFn } from 'ahooks'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'

import { useProfiles } from '@/hooks/use-profiles'
import { useVerge } from '@/hooks/use-verge'
import {
  getRuntimeState,
  reinstallService,
  restartCore,
  updateProfile,
} from '@/services/cmds'
import { mutate } from '@/services/mutate'
import { showNotice } from '@/services/notice-service'

import { openSendDiagnostics } from '../check/send-diagnostics-store'
import { explainSubscriptionError } from '../errors'
import { showSubscriptionError } from '../subscription/show-error'

import { tryFix } from './fix'
import { closeCoreTrouble, useCoreTrouble } from './store'

/** Plain-words dialog for a core that would not start or stopped, with the fixes that usually work. */
export const CoreTroubleDialog = () => {
  const { t } = useTranslation()
  const trouble = useCoreTrouble()
  const { current } = useProfiles()
  const { verge } = useVerge()
  const [busy, setBusy] = useState(false)
  const [details, setDetails] = useState(false)

  const attempt = useLockFn(async (fix: () => Promise<unknown>) => {
    setBusy(true)
    try {
      const outcome = await tryFix(fix, {
        running: async () => (await getRuntimeState()).mode !== 'NotRunning',
        vpnOn: () => !!(verge?.enable_tun_mode || verge?.enable_system_proxy),
      })
      if (outcome === 'notFixed') {
        showNotice.error('origami.coreTrouble.notFixed')
        return
      }
      closeCoreTrouble()
      showNotice.success(`origami.coreTrouble.${outcome}`)
    } catch (error) {
      // "The VPN works as before" is not true here: it does not run at all.
      if (explainSubscriptionError(error) === 'origami.notices.profileKept')
        showNotice.error('origami.coreTrouble.notFixed')
      else showSubscriptionError(error)
    } finally {
      setBusy(false)
    }
  })

  if (!trouble) return null

  const restart = () =>
    attempt(() =>
      mutate(() => restartCore(), { id: 'restart-core', errorNotice: false }),
    )

  const reinstall = () =>
    attempt(async () => {
      const { value } = await mutate(() => reinstallService(), {
        id: 'reinstall-service',
        errorNotice: false,
      })
      if (value.status === 'sidecar') {
        // The service did not take the core, which runs without it; the same words as in Settings.
        showNotice.warning(
          'settings.feedback.notifications.clashService.permissionFallback',
          { reason: value.reason },
          0,
        )
        return
      }
      await mutate(() => restartCore(), {
        id: 'restart-core',
        errorNotice: false,
      })
    })

  const uid = current?.type === 'remote' ? current.uid : undefined
  const refresh = (id: string) =>
    attempt(() => updateProfile(id, current?.option ?? undefined))

  return (
    <Dialog
      open
      className="o-rep o-trouble"
      maxWidth="xs"
      fullWidth
      onClose={busy ? undefined : closeCoreTrouble}
    >
      <DialogContent className="o-rep__body">
        <div className="o-trouble__title">{t('origami.coreTrouble.title')}</div>
        <p>{t(`origami.coreTrouble.${trouble.kind}`)}</p>
        <div className="o-trouble__fixes">
          {trouble.kind === 'config' && uid ? (
            <Button
              variant="contained"
              disabled={busy}
              onClick={() => refresh(uid)}
            >
              {t('origami.coreTrouble.refresh')}
            </Button>
          ) : (
            <Button variant="contained" disabled={busy} onClick={restart}>
              {t('origami.coreTrouble.restart')}
            </Button>
          )}
          {trouble.kind !== 'config' && (
            <Button variant="outlined" disabled={busy} onClick={reinstall}>
              {t('origami.coreTrouble.reinstall')}
            </Button>
          )}
        </div>
        <p className="o-hint">{t('origami.coreTrouble.stillBroken')}</p>
        {trouble.detail && (
          <>
            <button
              type="button"
              className="o-srv__link"
              onClick={() => setDetails(!details)}
            >
              {t('origami.coreTrouble.details')}
            </button>
            {details && (
              <pre className="o-trouble__detail">{trouble.detail}</pre>
            )}
          </>
        )}
      </DialogContent>
      <DialogActions>
        <Button
          startIcon={<SendRounded />}
          disabled={busy}
          onClick={() => openSendDiagnostics()}
        >
          {t('origami.coreTrouble.send')}
        </Button>
        <Button disabled={busy} onClick={closeCoreTrouble}>
          {t('origami.coreTrouble.close')}
        </Button>
      </DialogActions>
    </Dialog>
  )
}
