export type FixOutcome = 'fixed' | 'fixedOff' | 'notFixed'

/**
 * Runs a fix and asks the core how it went: a command that returned without an error does not mean
 * the core runs, and a running core does not mean the VPN is switched on.
 */
export const tryFix = async (
  fix: () => Promise<unknown>,
  state: { running: () => Promise<boolean>; vpnOn: () => boolean },
): Promise<FixOutcome> => {
  await fix()
  if (!(await state.running())) return 'notFixed'
  return state.vpnOn() ? 'fixed' : 'fixedOff'
}
