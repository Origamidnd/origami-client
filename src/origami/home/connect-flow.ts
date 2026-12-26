import type { ConnectMode } from './use-connection'

/** "Отменить" while connecting: the core finishes its step, then goes back off. */
export const connectUnlessCancelled = async ({
  connect,
  cancelled,
  turnOff,
}: {
  connect: () => Promise<void>
  cancelled: () => boolean
  turnOff: () => Promise<void>
}) => {
  await connect()
  if (cancelled()) await turnOff()
}

/** Switches off the given way without reading the switches: right after connecting the ones the
 * screen knows are still from before it. */
export const turnOffFor = async (
  mode: ConnectMode,
  {
    patchVerge,
    toggleSystemProxy,
  }: {
    patchVerge: (patch: { enable_tun_mode: boolean }) => Promise<unknown>
    toggleSystemProxy: (enabled: boolean) => Promise<unknown>
  },
) => {
  if (mode === 'tun') await patchVerge({ enable_tun_mode: false })
  else await toggleSystemProxy(false)
}

/**
 * Changes what goes through the VPN. While it is on, the way in use stays until the other one works:
 * without the service or after a failure nothing changes, the choice included.
 */
export const switchMode = async ({
  next,
  active,
  tunReady,
  remember,
  askService,
  turnOn,
  turnOff,
}: {
  next: ConnectMode
  /** The way in use now, or null while the VPN is off. */
  active: ConnectMode | null
  tunReady: boolean
  remember: (mode: ConnectMode) => void
  askService: () => void
  turnOn: (mode: ConnectMode) => Promise<unknown>
  turnOff: (mode: ConnectMode) => Promise<unknown>
}) => {
  if (!active || active === next) return remember(next)
  if (next === 'tun' && !tunReady) return askService()
  await turnOn(next)
  remember(next)
  await turnOff(active)
}
