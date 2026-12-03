import type {
  SearchAssignment,
  SearchEvaluation,
} from './teamNeighborhoodSearch'

export type RegionVariable = {
  member: string
  slot: number
  candidates: readonly string[]
  priority?: number
}

type Range = [number, number]
type Region = Range[]

export type RegionSearchCounts = {
  regions: number
  incompatible: number
  setRejected: number
  verified: number
  infeasible: number
  maxFixed: number
}

export type RegionSearchState = {
  domains: string
  frontier: Region[]
  counts: RegionSearchCounts
  best?: { assignment: SearchAssignment; evaluation: SearchEvaluation }
}

export type RegionSearchEvent = {
  kind: 'incumbent' | 'progress' | 'finished'
  state: RegionSearchState
  reason?: 'exhausted' | 'budget' | 'cancelled'
}

export type RegionSearchOptions = {
  variables: readonly RegionVariable[]
  /** Identity of the evaluation and structural constraints, for resumption. */
  context?: string
  /** Must reject only regions for which no valid completion exists. */
  setsPossible: (domains: readonly (readonly string[])[]) => boolean
  verify: (assignment: SearchAssignment) => SearchEvaluation
  maxRegions: number
  progressEvery: number
  signal?: AbortSignal
  resume?: RegionSearchState
}

function copyState(state: RegionSearchState): RegionSearchState {
  return {
    domains: state.domains,
    frontier: state.frontier.map((region) =>
      region.map(([start, end]) => [start, end])
    ),
    counts: { ...state.counts },
    best: state.best && {
      assignment: Object.fromEntries(
        Object.entries(state.best.assignment).map(([id, arts]) => [
          id,
          [...arts],
        ])
      ),
      evaluation: {
        ...state.best.evaluation,
        constraints: [...state.best.evaluation.constraints],
      },
    },
  }
}

/** Whether all variables can be assigned distinct items (bipartite matching). */
function hasMatching(domains: readonly (readonly string[])[]): boolean {
  const owner = new Map<string, number>()
  function augment(variable: number, seen: Set<string>): boolean {
    for (const id of domains[variable]) {
      if (seen.has(id)) continue
      seen.add(id)
      const previous = owner.get(id)
      if (previous === undefined || augment(previous, seen)) {
        owner.set(id, variable)
        return true
      }
    }
    return false
  }
  const order = domains
    .map((_, i) => i)
    .sort((a, b) => domains[a].length - domains[b].length)
  return order.every((i) => augment(i, new Set()))
}

/**
 * Splits disjoint regions into a single choice and the remaining choices.
 * The supplied ordering changes traversal only; it never prunes a region.
 */
export async function* searchTeamRegions(
  options: RegionSearchOptions
): AsyncGenerator<RegionSearchEvent> {
  const { variables, maxRegions, progressEvery } = options
  if (!Number.isSafeInteger(maxRegions) || maxRegions <= 0)
    throw new Error('maxRegions must be a positive safe integer')
  if (!Number.isSafeInteger(progressEvery) || progressEvery <= 0)
    throw new Error('progressEvery must be a positive safe integer')
  if (!variables.length) throw new Error('Search requires variables')
  const slots = new Set<string>()
  for (const variable of variables) {
    const key = JSON.stringify([variable.member, variable.slot])
    if (slots.has(key)) throw new Error(`Duplicate variable ${key}`)
    slots.add(key)
    if (new Set(variable.candidates).size !== variable.candidates.length)
      throw new Error(`Duplicate candidate in ${key}`)
  }
  const domains = JSON.stringify({ variables, context: options.context })
  const state: RegionSearchState = options.resume
    ? copyState(options.resume)
    : {
        domains,
        frontier: [variables.map(({ candidates }) => [0, candidates.length])],
        counts: {
          regions: 0,
          incompatible: 0,
          setRejected: 0,
          verified: 0,
          infeasible: 0,
          maxFixed: 0,
        },
      }
  if (state.domains !== domains) throw new Error('Search domains changed')
  for (const region of state.frontier)
    if (
      region.length !== variables.length ||
      region.some(
        ([start, end], i) =>
          !Number.isSafeInteger(start) ||
          !Number.isSafeInteger(end) ||
          start < 0 ||
          end < start ||
          end > variables[i].candidates.length
      )
    )
      throw new Error('Invalid search frontier')
  if (state.best) {
    const verified = options.verify(state.best.assignment)
    if (
      !verified.feasible ||
      verified.objective !== state.best.evaluation.objective ||
      JSON.stringify(verified.constraints) !==
        JSON.stringify(state.best.evaluation.constraints)
    )
      throw new Error('Saved best solution did not verify')
  }

  let processed = 0
  while (
    state.frontier.length &&
    processed < maxRegions &&
    !options.signal?.aborted
  ) {
    const region =
      state.counts.regions % 256 === 255
        ? state.frontier.shift()!
        : state.frontier.pop()!
    processed++
    state.counts.regions++
    const fixed = new Set<string>()
    let duplicate = false
    region.forEach(([start, end], i) => {
      if (end - start !== 1) return
      const id = variables[i].candidates[start]
      if (fixed.has(id)) duplicate = true
      fixed.add(id)
    })
    state.counts.maxFixed = Math.max(state.counts.maxFixed, fixed.size)
    const available = region.map(([start, end], i) =>
      variables[i].candidates
        .slice(start, end)
        .filter((id) => end - start === 1 || !fixed.has(id))
    )
    if (duplicate || !hasMatching(available)) state.counts.incompatible++
    else if (!options.setsPossible(available)) state.counts.setRejected++
    else {
      const choices = region
        .map(([start, end], i) => ({ i, size: end - start }))
        .filter(({ size }) => size > 1)
        .sort(
          (a, b) =>
            (variables[b.i].priority ?? 0) - (variables[a.i].priority ?? 0) ||
            available[a.i].length - available[b.i].length ||
            a.i - b.i
        )
      if (choices.length) {
        const i = choices[0].i
        const [start, end] = region[i]
        const remaining = region.map((range) => [...range] as Range)
        remaining[i] = [start + 1, end]
        const first = region.map((range) => [...range] as Range)
        first[i] = [start, start + 1]
        state.frontier.push(remaining, first)
      } else {
        const assignment: SearchAssignment = {}
        variables.forEach(({ member, slot }, i) => {
          ;(assignment[member] ??= [])[slot] = available[i][0]
        })
        const evaluation = options.verify(assignment)
        if (
          !Number.isFinite(evaluation.objective) ||
          evaluation.constraints.some((value) => !Number.isFinite(value))
        )
          throw new Error('Verifier returned a non-finite value')
        state.counts.verified++
        if (!evaluation.feasible) state.counts.infeasible++
        else if (
          !state.best ||
          evaluation.objective > state.best.evaluation.objective
        ) {
          state.best = { assignment, evaluation }
          yield { kind: 'incumbent', state: copyState(state) }
        }
      }
    }
    if (processed % progressEvery === 0) {
      yield { kind: 'progress', state: copyState(state) }
      await new Promise<void>((resolve) => setTimeout(resolve, 0))
    }
  }
  yield {
    kind: 'finished',
    state: copyState(state),
    reason: options.signal?.aborted
      ? 'cancelled'
      : state.frontier.length
        ? 'budget'
        : 'exhausted',
  }
}
