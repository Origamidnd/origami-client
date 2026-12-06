// When the servers were last checked, shared by the Servers tab and the simple mode's country list.
const CHECKED_AT_KEY = 'origami.serversCheckedAt'

/** A check older than this is redone before people pick by its numbers. */
export const RECHECK_AFTER_MS = 5 * 60 * 1000

export const readCheckedAt = () => {
  try {
    const value = Number(localStorage.getItem(CHECKED_AT_KEY))
    return Number.isFinite(value) && value > 0 ? value : null
  } catch {
    return null
  }
}

export const writeCheckedAt = (value: number) => {
  try {
    localStorage.setItem(CHECKED_AT_KEY, String(value))
  } catch {
    // Without storage the page simply checks again next time.
  }
}
