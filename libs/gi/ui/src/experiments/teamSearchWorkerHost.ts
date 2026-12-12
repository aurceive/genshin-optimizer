import { SandboxStorage } from '@genshin-optimizer/common/database'
import { ArtCharDatabase } from '@genshin-optimizer/gi/db'
import type { TeamTargetSpec } from './teamCandidate'
import {
  type PreparedTeamSearch,
  prepareTeamStarts,
  runLocalStart,
  type TeamEnvelope,
} from './teamConstructiveSearch'
import type { LocalScore } from './teamLocalSearch'
import {
  type RegionSearchCounts,
  type RegionSearchState,
  searchTeamRegions,
  UNKNOWN_BOUND,
} from './teamRegionSearch'
import { createSearchSpace, type SearchRegion } from './teamSearchSpace'
import type { SearchAssignment, SearchEvaluation } from './teamSearchTypes'

/** Everything a search thread needs; the same in every thread of a run. */
export type TeamSearchProblem = {
  database: ReturnType<ArtCharDatabase['exportGOOD']>
  teamId: string
  objective: TeamTargetSpec
  constraints: { target: TeamTargetSpec; minimum: number }[]
}

export type TeamSearchCommand =
  /**
   * Must come first. `initial` also asks for the state before the first
   * region, with the saved search to check, if any.
   */
  | {
      command: 'prepare'
      problem: TeamSearchProblem
      initial?: { resume?: RegionSearchState }
    }
  /** Run one start of the local search to its end. */
  | { command: 'start'; seed: number }
  /** Look for the best team among whole builds until it is proven. */
  | { command: 'fronts'; record?: number }
  /** The objective of a new best team, for the thread searching fronts. */
  | { command: 'newRecord'; record: number }
  /** Compute what every thread needs before it can search regions. */
  | { command: 'envelope' }
  /** Search inside the given open regions for about `ms`. */
  | {
      command: 'regions'
      /** Needed once per thread, unless the thread computed it itself. */
      envelope?: TeamEnvelope
      frontier: SearchRegion[]
      bounds: number[]
      best?: RegionSearchState['best']
      /** Close regions rather than open new ones: the lowest bound first. */
      closing: boolean
      ms: number
    }

export type TeamSearchReply =
  /** The thread's code is loaded; sent once, before anything else. */
  | { reply: 'loaded' }
  /** `starts`: whether the problem has a local search at all. */
  | { reply: 'prepared'; starts: boolean; initial?: RegionSearchState }
  /** A better team; `evaluation` is the calculator's. */
  | {
      reply: 'record'
      team: SearchAssignment
      value: LocalScore
      evaluation: SearchEvaluation
    }
  /** The start ended in `value`, or found no team. */
  | { reply: 'startDone'; value?: LocalScore }
  /** No team that the front search has not seen yet exceeds this. */
  | { reply: 'frontsLimit'; limit: number }
  /** `proven`: no team beats the best one; otherwise the search gave up. */
  | { reply: 'frontsDone'; proven: boolean }
  | { reply: 'envelope'; envelope?: TeamEnvelope }
  | { reply: 'regionsDone'; result: RegionSlice }
  | { reply: 'error'; message: string }

/** What became of the regions a thread was given. */
export type RegionSlice = {
  /** The parts that are still open, with their bounds. */
  frontier: SearchRegion[]
  bounds: number[]
  counts: RegionSearchCounts
  /** Cartesian points checked and excluded. */
  checked: string
  excluded: string
  best?: RegionSearchState['best']
}

export const emptyCounts = (): RegionSearchCounts => ({
  regions: 0,
  incompatible: 0,
  setRejected: 0,
  verified: 0,
  infeasible: 0,
  maxFixed: 0,
  matchingPrunedItems: 0,
  setPrunedItems: 0,
  groupSplits: 0,
  boundRejected: 0,
  boundPrunedItems: 0,
})

type Prepared = Pick<
  ReturnType<typeof prepareTeamStarts>,
  'local' | 'fronts' | 'initialState' | 'envelope'
> & {
  evaluator: Pick<PreparedTeamSearch['evaluator'], 'evaluate'>
  complete: (
    envelope?: TeamEnvelope
  ) => Promise<Pick<PreparedTeamSearch, 'options'>>
}

/**
 * How long the front search keeps its thread before it looks for a new record,
 * and how often it reports its limit.
 */
const FRONTS_PAUSE_MS = 250

/** The search side of a worker, separate from `self` so tests can host it. */
export function createTeamSearchHost(
  post: (reply: TeamSearchReply) => void,
  prepare: (problem: TeamSearchProblem) => Prepared = prepareProblem
) {
  let prepared: Prepared | undefined
  let envelope: TeamEnvelope | undefined
  let complete: ReturnType<Prepared['complete']> | undefined
  /** Objective to beat for the front search. */
  let record: number | undefined
  const raiseRecord = (value: number | undefined) => {
    if (value !== undefined && !(value <= record!)) record = value
  }

  /** True when the record is proven, false if the fronts cannot decide. */
  async function searchFronts({ evaluator, local, fronts }: Prepared) {
    const search = fronts?.()
    if (!search || !local) return false
    let paused = performance.now()
    try {
      for (const limit of search({
        record: () => record,
        onTeam: (assign) => {
          const team = local.toAssignment(assign)
          const evaluation = evaluator.evaluate(team)
          const { objective, feasible } = evaluation
          if (!feasible || !Number.isFinite(objective) || objective <= record!)
            return
          record = objective
          const value = { deficit: 0, objective }
          post({ reply: 'record', team, value, evaluation })
        },
      })) {
        if (performance.now() - paused < FRONTS_PAUSE_MS) continue
        if (limit !== undefined && Number.isFinite(limit))
          post({ reply: 'frontsLimit', limit })
        // lets a message with a new record in
        await new Promise((resolve) => setTimeout(resolve, 0))
        paused = performance.now()
      }
      return true
    } catch (error) {
      // more builds than an array or a map can hold
      if (error instanceof RangeError) return false
      throw error
    }
  }

  async function handle(data: TeamSearchCommand) {
    if (data.command === 'prepare') {
      prepared = prepare(data.problem)
      post({
        reply: 'prepared',
        starts: !!prepared.local,
        initial:
          data.initial && (await prepared.initialState(data.initial.resume)),
      })
      return
    }
    if (!prepared) throw new Error('The search was not prepared')
    switch (data.command) {
      case 'newRecord':
        raiseRecord(data.record)
        return
      case 'fronts':
        raiseRecord(data.record)
        post({ reply: 'frontsDone', proven: await searchFronts(prepared) })
        return
      case 'start': {
        const { local, evaluator } = prepared
        if (!local) throw new Error('The problem has no local search')
        const value = await runLocalStart(local, data.seed, {
          shouldStop: () => false,
          onRecord: (team, value) =>
            post({
              reply: 'record',
              team,
              value,
              evaluation: evaluator.evaluate(team),
            }),
        })
        post({ reply: 'startDone', value })
        return
      }
      case 'envelope':
        envelope = prepared.envelope?.()
        post({ reply: 'envelope', envelope })
        return
      case 'regions':
        envelope ??= data.envelope
        complete ??= prepared.complete(envelope)
        post({
          reply: 'regionsDone',
          result: await searchSlice((await complete).options, data),
        })
    }
  }
  post({ reply: 'loaded' })
  return async (data: TeamSearchCommand) => {
    try {
      await handle(data)
    } catch (error) {
      post({
        reply: 'error',
        message: error instanceof Error ? error.message : String(error),
      })
    }
  }
}

async function searchSlice(
  options: PreparedTeamSearch['options'],
  {
    frontier,
    bounds,
    best,
    closing,
    ms,
  }: Extract<TeamSearchCommand, { command: 'regions' }>
): Promise<RegionSlice> {
  // A search of its own in which everything outside the regions is excluded.
  const space = createSearchSpace(options.variables, options.context)
  const size = frontier.reduce(
    (sum, region) => sum + space.regionSize(region),
    BigInt(0)
  )
  const outside = space.total - size
  for await (const { kind, state } of searchTeamRegions({
    ...options,
    trackCartesian: true,
    maxMs: ms,
    ...(closing && { frontierLimit: 0 }),
    resume: {
      domains: space.identity,
      frontier,
      bounds,
      counts: emptyCounts(),
      accounting: {
        total: space.total.toString(),
        checked: '0',
        excluded: outside.toString(),
        remaining: size.toString(),
      },
      best,
    },
  })) {
    if (kind !== 'finished') continue
    const { checked, excluded } = state.accounting!
    return {
      frontier: state.frontier,
      bounds: state.bounds ?? state.frontier.map(() => UNKNOWN_BOUND),
      counts: state.counts,
      checked,
      excluded: (BigInt(excluded) - outside).toString(),
      best: state.best,
    }
  }
  throw new Error('Region search did not finish')
}

function prepareProblem(problem: TeamSearchProblem) {
  const database = new ArtCharDatabase(1, new SandboxStorage({}))
  // invalid entries are reported by the preparation, which imports it again
  database.importGOOD(problem.database, false, false, true)
  return prepareTeamStarts(
    database,
    problem.teamId,
    problem.objective,
    problem.constraints
  )
}
