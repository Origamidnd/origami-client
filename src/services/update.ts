import {
  check,
  type CheckOptions,
  type Update,
} from '@tauri-apps/plugin-updater'

// OrigamiVPN: the plugin asks the addresses one after another (GitHub, then our mirror) and
// applies this limit to each check request; a GitHub that hangs must leave time for the mirror.
const ENDPOINT_TIMEOUT_MS = 12_000

// The plugin's version comparator is overridden in src-tauri/src/lib.rs, so an update
// returned by `check` is already installable and needs no extra filtering here.
export const checkForUpdate = async (
  options?: CheckOptions,
): Promise<Update | null> => {
  return check({ timeout: ENDPOINT_TIMEOUT_MS, ...options })
}
