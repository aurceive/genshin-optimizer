import {
  better,
  type createLocalSearch,
  type LocalScore,
} from './localSearch.js'
import type { Team } from './problem.js'

/** Starts that must end in the same best value before more are pointless. */
const AGREEMENT = 3
/** Starts in a row that find nothing better, after which to give up. */
const FRUITLESS = 10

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
    finish(value: LocalScore | undefined) {
      if (value) {
        ends.push(value)
        this.record(value)
      }
      fruitless++
    },
    /** Whether another start is hardly worth it: evidence, not a proof. */
    get done() {
      return (
        fruitless >= FRUITLESS ||
        (!!best &&
          ends.filter((value) => !better(best!, value)).length >= AGREEMENT)
      )
    },
  }
}

/**
 * Where nothing tight is known about the targets, a member step would go
 * through nearly all builds. It ends after this time with a good one.
 */
const STEP_MS = 3000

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
 * One start of the local search: seed 0 is an empty team, the others are
 * random teams. Returns the value the start ended in.
 */
export async function runStart(
  search: ReturnType<typeof createLocalSearch>,
  memberCount: number,
  seed: number,
  onRecord: (team: Team, value: LocalScore) => void
): Promise<LocalScore | undefined> {
  const result = await search.run(
    seed
      ? search.randomStart(seededRandom(seed))
      : Array.from({ length: memberCount }, () => undefined),
    { onRecord, stepMs: STEP_MS }
  )
  return result?.value
}
