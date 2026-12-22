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
