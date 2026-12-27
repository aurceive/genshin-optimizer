import {
  better,
  type createLocalSearch,
  type LocalScore,
  type StartAssignment,
} from './localSearch.js'
import type { Team } from './problem.js'

/** Fresh starts that must end in the same best value before more are pointless. */
const AGREEMENT = 3
/**
 * Fresh starts in a row without anything better, after which to give up: with a
 * team, and without any.
 */
const FRUITLESS = 40
const TEAMLESS = 10

/** Keeps track of independent starts of the local search. */
export function createStarts() {
  let best: LocalScore | undefined
  let fruitless = 0
  const ends: LocalScore[] = []
  return {
    /** The value of a team found by any search. */
    record(value: LocalScore) {
      if (!better(value, best)) return
      best = value
      fruitless = 0
    },
    /** A start ran to its end with this value, or found no team. */
    finish(value: LocalScore | undefined, fresh = true) {
      if (value) {
        // the others start from the best team, so ending there says little
        if (fresh) ends.push(value)
        this.record(value)
      }
      if (fresh) fruitless++
    },
    /** Whether another start is hardly worth it: evidence, not a proof. */
    get done() {
      return (
        fruitless >= (best ? FRUITLESS : TEAMLESS) ||
        (!!best &&
          ends.filter((value) => !better(best!, value)).length >= AGREEMENT)
      )
    },
  }
}

/**
 * Where nothing tight is known about the targets, a member step would go
 * through nearly all builds. It ends after this time with a good one, sooner if
 * there is a quick way to one.
 */
const STEP_MS = 3000
const QUICK_STEP_MS = 100
/** Every so many starts one is independent of the best team. */
const FRESH_EVERY = 3
/** Whether a start does not go on from the best team, if that is known. */
export const isFresh = (seed: number, best: Team | undefined) =>
  !best || seed % FRESH_EVERY === 0

/** Reproducible uniform numbers in [0, 1) (mulberry32). */
function seededRandom(seed: number) {
  let state = seed
  return () => {
    state = (state + 0x6d2b79f5) | 0
    let t = Math.imul(state ^ (state >>> 15), 1 | state)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/**
 * One start of the local search: seed 0 is an empty team, others are random
 * teams, or keep two random members of the team that is known as the best.
 * Returns the value the start ended in.
 */
export async function runStart(
  search: ReturnType<typeof createLocalSearch>,
  memberCount: number,
  seed: number,
  onRecord: (team: Team, value: LocalScore) => void,
  best?: Team
): Promise<LocalScore | undefined> {
  const random = seededRandom(seed)
  let start: StartAssignment = Array.from(
    { length: memberCount },
    () => undefined
  )
  if (seed) start = search.randomStart(random)
  if (best && !isFresh(seed, best)) {
    const kept = new Set<number>()
    while (kept.size < Math.min(2, memberCount - 1))
      kept.add(Math.floor(random() * memberCount))
    const used = new Set([...kept].flatMap((m) => best[m]))
    start = start.map((ids, m) => {
      if (kept.has(m)) return best[m]
      return ids?.some((id) => used.has(id)) ? undefined : ids
    })
  }
  const result = await search.run(start, {
    onRecord,
    stepMs: search.isQuick ? QUICK_STEP_MS : STEP_MS,
  })
  return result?.value
}
