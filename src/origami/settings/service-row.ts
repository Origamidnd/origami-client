import { reinstallService, restartCore, type RunState } from '@/services/cmds'
import { mutate } from '@/services/mutate'

/** What the row about the service says; each trouble has its own words and its own button. */
export const serviceRow = ({
  service,
  serviceUsable,
  opInFlight,
}: Pick<RunState, 'service' | 'serviceUsable' | 'opInFlight'>) => {
  if (serviceUsable) return 'ok'
  if (opInFlight) return 'checking'
  if (service === 'notInstalled') return 'missing'
  if (service === 'versionMismatch') return 'outdated'
  if (service === 'unavailable') return 'silent'
  return 'checking'
}

/** Throws when the service was not installed or the VPN did not restart with it. */
export const reinstallAndRestart = async (): Promise<
  | { status: 'done' }
  | { status: 'busy' }
  /** The service did not take the core, which runs without it. */
  | { status: 'sidecar'; reason: string }
> => {
  const installed = await mutate(() => reinstallService(), {
    id: 'reinstall-service',
    errorNotice: false,
  })
  if (!installed.ok) return { status: 'busy' }
  if (installed.value.status === 'sidecar') return installed.value
  const restarted = await mutate(() => restartCore(), {
    id: 'restart-core',
    errorNotice: false,
  })
  return { status: restarted.ok ? 'done' : 'busy' }
}
