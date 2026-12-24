import { createFrontSearch } from './frontSearch.js'
import { createLocalSearch, type LocalScore } from './localSearch.js'
import { createTeamModel, type TeamModel } from './model.js'
import {
  reachesMinima,
  type Team,
  type TeamProblem,
  type TeamValue,
} from './problem.js'
import { runStart } from './starts.js'

export type SearchCommand =
  /** Must come first. */
  | { command: 'prepare'; problem: TeamProblem }
  /** Look for the best team among whole builds until it is proven. */
  | { command: 'fronts'; record?: number }
  /** The objective of a new best team, for the thread searching fronts. */
  | { command: 'record'; objective: number }
  /** Run one start of the local search to its end. */
  | { command: 'start'; seed: number }

export type SearchReply =
  | { reply: 'prepared' }
  /** A team that reaches the minima, with the values of the folded targets. */
  | { reply: 'team'; team: Team; value: TeamValue }
  /** No team that the front search has not seen yet exceeds this. */
  | { reply: 'limit'; limit: number }
  /** `proven`: no team beats the best one; otherwise the search gave up. */
  | { reply: 'frontsDone'; proven: boolean }
  /** The start ended in `value`, or found no team. */
  | { reply: 'startDone'; value?: LocalScore }
  | { reply: 'error'; message: string }

/**
 * How long the front search keeps its thread before it looks for a new record,
 * and how often it reports its limit.
 */
const PAUSE_MS = 250

/** The search side of a worker, separate from `self` so tests can host it. */
export function createSearchHost(post: (reply: SearchReply) => void) {
  let model: TeamModel | undefined
  let local: ReturnType<typeof createLocalSearch> | undefined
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
  async function searchFronts(model: TeamModel): Promise<boolean> {
    const search = createFrontSearch(model)
    if (!search) return false
    let paused = performance.now()
    try {
      for (const limit of search({
        record: () => record,
        onTeam: (team) => {
          if (valueOfTeam(model, team).objective <= record!) return
          raise(offer(model, team)?.objective)
        },
      })) {
        if (performance.now() - paused < PAUSE_MS) continue
        if (limit !== undefined && Number.isFinite(limit))
          post({ reply: 'limit', limit })
        // lets a message with a new record in
        await new Promise((resolve) => setTimeout(resolve, 0))
        paused = performance.now()
      }
      return true
    } catch (error) {
      // more builds than can be compared
      if (error instanceof RangeError) return false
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
        post({ reply: 'frontsDone', proven: await searchFronts(current) })
        return
      case 'start': {
        local ??= createLocalSearch(current)
        const value = await runStart(
          local,
          current.pools.length,
          data.seed,
          (team, { deficit }) => {
            if (!deficit) offer(current, team)
          }
        )
        post({ reply: 'startDone', value })
      }
    }
  }
  return async (data: SearchCommand) => {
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
