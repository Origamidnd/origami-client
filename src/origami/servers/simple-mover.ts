import type { SimpleMove } from './simple'

// The same move again this soon means the core did not take it; trying in a loop would only close
// connections over and over.
const RETRY_AFTER_MS = 30 * 1000

export interface MoverSteps {
  /** What is left to move, by the newest data and the newest choice. */
  plan: () => SimpleMove[]
  /** Names the choice the plan is made by. A plan of another choice is dropped where it stands. */
  choice: () => string
  /** Whether the core took the move. */
  apply: (move: SimpleMove) => Promise<boolean>
  /** Reads the groups again after the moves. */
  refresh: () => Promise<unknown>
  /** The groups that could not be moved twice in a row, told once. */
  failed: (moves: SimpleMove[]) => void
}

/**
 * Moves the groups one by one until nothing is left. A choice made meanwhile is taken up before the
 * next group, and a move the core refused is tried again by itself.
 */
export const createMover = (steps: MoverSteps) => {
  // The last try of every group: where to, when, and how many times in a row it was refused.
  const tried = new Map<string, { to: string; at: number; refused: number }>()
  let busy = false
  let stopped = false
  let timer: ReturnType<typeof setTimeout> | undefined

  const waitLeft = (move: SimpleMove) => {
    const last = tried.get(move.group)
    return last?.to === move.to ? last.at + RETRY_AFTER_MS - Date.now() : 0
  }

  const run = async () => {
    while (!stopped) {
      const choice = steps.choice()
      const moves = steps.plan()
      const due = moves.filter((move) => waitLeft(move) <= 0)
      if (due.length === 0) {
        if (moves.length > 0) {
          timer = setTimeout(
            () => void wake(),
            Math.min(...moves.map(waitLeft)),
          )
        }
        return
      }
      const failed: SimpleMove[] = []
      for (const move of due) {
        if (steps.choice() !== choice) break
        const last = tried.get(move.group)
        const before = last?.to === move.to ? last.refused : 0
        const ok = await steps.apply(move)
        if (stopped) return
        const refused = ok ? 0 : before + 1
        tried.set(move.group, { to: move.to, at: Date.now(), refused })
        if (refused === 2) failed.push(move)
      }
      if (failed.length > 0) steps.failed(failed)
      await steps.refresh()
    }
  }

  const wake = async () => {
    if (busy || stopped) return
    busy = true
    clearTimeout(timer)
    try {
      await run()
    } finally {
      busy = false
    }
  }

  return {
    wake,
    stop: () => {
      stopped = true
      clearTimeout(timer)
    },
  }
}
