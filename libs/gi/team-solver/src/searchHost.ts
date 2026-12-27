import {
  createFrontSearch,
  type FrontResult,
  type FrontWork,
  type SearchStage,
} from './frontSearch.js'
import { createLocalSearch, type LocalScore } from './localSearch.js'
import { createTeamModel, type TeamModel } from './model.js'
import {
  reachesMinima,
  type Team,
  type TeamProblem,
  type TeamValue,
} from './problem.js'
import { isFresh, runStart } from './starts.js'

export type SearchCommand =
  /** Must come first. */
  | { command: 'prepare'; problem: TeamProblem }
  /**
   * Look for the best team among whole builds until it is proven. With `share`
   * the work that takes long is given away, and `results` must follow.
   */
  | { command: 'fronts'; record?: number; share: boolean }
  /** The results of shared work; without them the search gives up. */
  | { command: 'results'; results?: FrontResult[] }
  /** Do a part of shared work. */
  | { command: 'work'; id: number; work: FrontWork; record?: number }
  /** The objective of a new best team, for the thread searching fronts. */
  | { command: 'record'; objective: number }
  /** Run one start of the local search to its end. */
  | { command: 'start'; seed: number; best?: Team }

export type SearchReply =
  | { reply: 'prepared' }
  /** A team that reaches the minima, with the values of the folded targets. */
  | { reply: 'team'; team: Team; value: TeamValue }
  /** No team that the front search has not seen yet exceeds this. */
  | { reply: 'limit'; limit: number }
  /** What the front search is doing now. */
  | { reply: 'stage'; stage: SearchStage }
  /** Work of the front search that others can do. */
  | { reply: 'share'; work: FrontWork }
  /** Without `results`: there are too many builds. */
  | { reply: 'workDone'; id: number; results?: FrontResult[] }
  /** `proven`: no team beats the best one; otherwise the search gave up. */
  | { reply: 'frontsDone'; proven: boolean }
  /** The start ended in `value`, or found no team; for `fresh` see `isFresh`. */
  | { reply: 'startDone'; fresh: boolean; value?: LocalScore }
  | { reply: 'error'; message: string }

/**
 * How long the front search keeps its thread before it looks for a new record,
 * and how often it reports its limit.
 */
const PAUSE_MS = 250
/** A front that takes longer than this is worth sharing. */
const SHARE_AFTER_MS = 50

/**
 * The search side of a worker, separate from `self` so that tests can host it.
 * Nothing ends a search in their thread but `stop`.
 */
export function createSearchHost(
  post: (reply: SearchReply) => void,
  shareAfterMs = SHARE_AFTER_MS
) {
  let model: TeamModel | undefined
  let stopped = false
  let local: ReturnType<typeof createLocalSearch> | undefined
  let fronts: ReturnType<typeof createFrontSearch> | undefined
  /** Called with the results of the work that was given away. */
  let resume: ((builds: FrontResult[] | undefined) => void) | undefined
  /** Objective to beat for the front search. */
  let record: number | undefined
  const raise = (value: number | undefined) => {
    if (value !== undefined && !(value <= record!)) record = value
  }

  function valueOfTeam(model: TeamModel, team: Team): TeamValue {
    const inputs = new Float64Array(model.inputCount)
    team.forEach((ids, member) => {
      ids.forEach((id, slot) => {
        const values = model.contribution(member, slot, id)
        for (let k = 0; k < inputs.length; k++) inputs[k] += values[k]
      })
    })
    const [objective, ...constraints] = Array.from(model.evaluate(inputs))
    return { objective, constraints }
  }
  /** Posts the team if it may be shown; its value then. */
  function offer(model: TeamModel, team: Team): TeamValue | undefined {
    const value = valueOfTeam(model, team)
    if (
      !Number.isFinite(value.objective) ||
      !reachesMinima(value.constraints, model.minima)
    )
      return undefined
    post({ reply: 'team', team, value })
    return value
  }

  /** True when the record is proven, false if the fronts cannot decide. */
  async function searchFronts(
    model: TeamModel,
    share: boolean
  ): Promise<boolean> {
    fronts ??= createFrontSearch(model)
    if (!fronts) return false
    let stage: SearchStage | undefined
    let posted: SearchStage | undefined
    let postedAt = Number.NEGATIVE_INFINITY
    function postStage() {
      if (!stage || stage === posted) return
      post({ reply: 'stage', stage })
      posted = stage
      postedAt = performance.now()
    }
    const steps = fronts.search({
      record: () => record,
      onStage: (next) => {
        stage = next
        if (performance.now() - postedAt >= PAUSE_MS) postStage()
      },
      ...(share && { shareAfterMs }),
      onTeam: (team) => {
        if (valueOfTeam(model, team).objective <= record!) return
        raise(offer(model, team)?.objective)
      },
    })
    let paused = performance.now()
    let step = steps.next()
    while (!step.done) {
      const { value } = step
      if (typeof value === 'object') {
        const results = new Promise<FrontResult[] | undefined>((resolve) => {
          resume = resolve
        })
        // the receiver counts on from here
        postStage()
        post({ reply: 'share', work: value })
        const builds = await results
        if (!builds) return false
        step = steps.next(builds)
        continue
      }
      if (performance.now() - paused >= PAUSE_MS) {
        if (value !== undefined && Number.isFinite(value))
          post({ reply: 'limit', limit: value })
        // lets a message with a new record in
        await new Promise((resolve) => setTimeout(resolve, 0))
        if (stopped) return false
        paused = performance.now()
      }
      step = steps.next()
    }
    return true
  }
  /** The result, or undefined if there are more builds than can be compared. */
  async function unlessTooMany<T>(run: () => T | Promise<T>) {
    try {
      return await run()
    } catch (error) {
      if (error instanceof RangeError) return undefined
      throw error
    }
  }

  async function handle(data: SearchCommand) {
    if (data.command === 'prepare') {
      model = createTeamModel(data.problem)
      post({ reply: 'prepared' })
      return
    }
    if (!model) throw new Error('The search was not prepared')
    const current = model
    switch (data.command) {
      case 'record':
        raise(data.objective)
        return
      case 'fronts':
        raise(data.record)
        post({
          reply: 'frontsDone',
          proven:
            (await unlessTooMany(() => searchFronts(current, data.share))) ??
            false,
        })
        return
      case 'results':
        resume?.(data.results)
        return
      case 'work': {
        raise(data.record)
        fronts ??= createFrontSearch(current)
        const results = await unlessTooMany(() =>
          fronts!.work(data.work, () => record)
        )
        post({ reply: 'workDone', id: data.id, results })
        return
      }
      case 'start': {
        local ??= createLocalSearch(current)
        const value = await runStart(
          local,
          current.pools.length,
          data.seed,
          (team, { deficit }) => {
            if (!deficit) offer(current, team)
          },
          data.best
        )
        post({
          reply: 'startDone',
          fresh: isFresh(data.seed, data.best),
          value,
        })
      }
    }
  }
  return {
    async handle(data: SearchCommand) {
      try {
        await handle(data)
      } catch (error) {
        post({
          reply: 'error',
          message: error instanceof Error ? error.message : String(error),
        })
      }
    },
    stop() {
      stopped = true
    },
  }
}
