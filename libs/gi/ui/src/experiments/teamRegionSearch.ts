import { matchingSupportedDomains } from './teamConstraintPropagation'
import type {
  RegionVariable,
  SearchRange,
  SearchRegion,
} from './teamSearchSpace'
import { createSearchSpace } from './teamSearchSpace'
import type { SearchAssignment, SearchEvaluation } from './teamSearchTypes'

export type { RegionVariable } from './teamSearchSpace'

export type RegionSearchCounts = {
  regions: number
  incompatible: number
  setRejected: number
  verified: number
  infeasible: number
  maxFixed: number
  matchingPrunedItems?: number
  setPrunedItems?: number
  groupSplits?: number
}

export type RegionSearchState = {
  domains: string
  frontier: SearchRegion[]
  counts: RegionSearchCounts
  best?: { assignment: SearchAssignment; evaluation: SearchEvaluation }
}

export type RegionSearchEvent = {
  kind: 'incumbent' | 'progress' | 'finished'
  state: RegionSearchState
  reason?: 'exhausted' | 'budget' | 'cancelled'
}

export type RegionSearchMetrics = {
  preparationMs: number
  matchingMs: number
  setsMs: number
  verificationMs: number
  totalCartesian: string
  frontierCartesian: string
  frontierRegions: number
  maxFrontierRegions: number
}

export function createRegionSearchMetrics(): RegionSearchMetrics {
  return {
    preparationMs: 0,
    matchingMs: 0,
    setsMs: 0,
    verificationMs: 0,
    totalCartesian: '0',
    frontierCartesian: '0',
    frontierRegions: 0,
    maxFrontierRegions: 0,
  }
}

export type RegionSearchOptions = {
  variables: readonly RegionVariable[]
  /** Identity of the evaluation and structural constraints, for resumption. */
  context?: string
  /** Must reject only regions for which no valid completion exists. */
  setsPossible: (domains: readonly (readonly string[])[]) => boolean
  /** Optional conservative propagation; each returned domain is a subset. */
  propagateSets?: (
    domains: readonly (readonly string[])[]
  ) => readonly (readonly string[])[] | undefined
  propagateAllDifferent?: boolean
  metrics?: RegionSearchMetrics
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
 * Splits disjoint regions by group or item. Ordering changes traversal only;
 * supplied propagation must discard only choices without valid completions.
 */
export async function* searchTeamRegions(
  options: RegionSearchOptions
): AsyncGenerator<RegionSearchEvent> {
  const { variables, maxRegions, progressEvery } = options
  if (!Number.isSafeInteger(maxRegions) || maxRegions <= 0)
    throw new Error('maxRegions must be a positive safe integer')
  if (!Number.isSafeInteger(progressEvery) || progressEvery <= 0)
    throw new Error('progressEvery must be a positive safe integer')
  const space = createSearchSpace(variables, options.context)
  const indices = variables.map(
    ({ candidates }) => new Map(candidates.map((id, i) => [id, i]))
  )
  const domains = space.identity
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
          ...(options.propagateAllDifferent || options.propagateSets
            ? { matchingPrunedItems: 0, setPrunedItems: 0, groupSplits: 0 }
            : {}),
        },
      }
  if (state.domains !== domains) throw new Error('Search domains changed')
  for (const region of state.frontier) space.validateRegion(region)
  function recordFrontierMaximum() {
    if (options.metrics)
      options.metrics.maxFrontierRegions = Math.max(
        options.metrics.maxFrontierRegions,
        state.frontier.length
      )
  }
  recordFrontierMaximum()
  function measureFrontier() {
    if (!options.metrics) return
    options.metrics.totalCartesian = space.total.toString()
    options.metrics.frontierCartesian = state.frontier
      .reduce((sum, region) => sum + space.regionSize(region), BigInt(0))
      .toString()
    options.metrics.frontierRegions = state.frontier.length
  }
  if (state.best) {
    const verificationStarted = options.metrics ? performance.now() : 0
    const verified = options.verify(state.best.assignment)
    if (options.metrics)
      options.metrics.verificationMs += performance.now() - verificationStarted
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
    let available: readonly (readonly string[])[] = region.map(
      ([start, end], i) =>
        variables[i].candidates
          .slice(start, end)
          .filter((id) => end - start === 1 || !fixed.has(id))
    )
    let rejected: 'incompatible' | 'setRejected' | undefined = duplicate
      ? 'incompatible'
      : undefined
    while (!rejected) {
      const previousSizes = available.map((domain) => domain.length)
      const matchingStarted = options.metrics ? performance.now() : 0
      if (options.propagateAllDifferent) {
        const supported = matchingSupportedDomains(available)
        if (options.metrics)
          options.metrics.matchingMs += performance.now() - matchingStarted
        if (!supported) {
          rejected = 'incompatible'
          break
        }
        state.counts.matchingPrunedItems =
          (state.counts.matchingPrunedItems ?? 0) +
          available.reduce(
            (total, domain, i) => total + domain.length - supported[i].length,
            0
          )
        available = supported
      } else {
        const possible = hasMatching(available)
        if (options.metrics)
          options.metrics.matchingMs += performance.now() - matchingStarted
        if (!possible) {
          rejected = 'incompatible'
          break
        }
      }
      const setsStarted = options.metrics ? performance.now() : 0
      const possibleSets = options.setsPossible(available)
      if (options.metrics)
        options.metrics.setsMs += performance.now() - setsStarted
      if (!possibleSets) {
        rejected = 'setRejected'
        break
      }
      if (options.propagateSets) {
        const propagationStarted = options.metrics ? performance.now() : 0
        const supported = options.propagateSets(available)
        if (options.metrics)
          options.metrics.setsMs += performance.now() - propagationStarted
        if (!supported) {
          rejected = 'setRejected'
          break
        }
        if (supported.length !== available.length)
          throw new Error(
            'Set propagation returned the wrong number of domains'
          )
        for (let i = 0; i < supported.length; i++) {
          const before = new Set(available[i])
          if (
            new Set(supported[i]).size !== supported[i].length ||
            supported[i].some((id) => !before.has(id))
          )
            throw new Error('Set propagation returned an invalid domain')
        }
        if (supported.some((domain) => !domain.length)) {
          rejected = 'setRejected'
          break
        }
        state.counts.setPrunedItems =
          (state.counts.setPrunedItems ?? 0) +
          available.reduce(
            (total, domain, i) => total + domain.length - supported[i].length,
            0
          )
        available = supported.map((domain, i) => {
          const keep = new Set(domain)
          return available[i].filter((id) => keep.has(id))
        })
      }
      if (available.every((domain, i) => domain.length === previousSizes[i]))
        break
    }
    if (rejected) state.counts[rejected]++
    else {
      let choices = region
        .map(([start, end], i) => ({ i, size: end - start }))
        .filter(({ size }) => size > 1)
        .sort(
          (a, b) =>
            (variables[b.i].priority ?? 0) - (variables[a.i].priority ?? 0) ||
            available[a.i].length - available[b.i].length ||
            a.i - b.i
        )
      const grouped = choices.filter(({ i }) => {
        const groups = variables[i].groups
        if (!groups) return false
        return (
          new Set(available[i].map((id) => groups[indices[i].get(id)!])).size >
          1
        )
      })
      if (grouped.length) choices = grouped
      if (choices.length) {
        const i = choices[0].i
        const [start, end] = region[i]
        const choice =
          options.propagateAllDifferent || options.propagateSets
            ? indices[i].get(available[i][0])!
            : start
        let boundary = choice + 1
        if (grouped.length) {
          state.counts.groupSplits = (state.counts.groupSplits ?? 0) + 1
          const groups = variables[i].groups!
          while (boundary < end && groups[boundary] === groups[choice])
            boundary++
        }
        const remaining = region.map((range) => [...range] as SearchRange)
        remaining[i] = [boundary, end]
        const first = region.map((range) => [...range] as SearchRange)
        first[i] = [choice, boundary]
        if (boundary < end) state.frontier.push(remaining)
        state.frontier.push(first)
        recordFrontierMaximum()
      } else {
        const assignment: SearchAssignment = Object.create(null)
        variables.forEach(({ member, slot }, i) => {
          ;(assignment[member] ??= [])[slot] = available[i][0]
        })
        const verificationStarted = options.metrics ? performance.now() : 0
        const evaluation = options.verify(assignment)
        if (options.metrics)
          options.metrics.verificationMs +=
            performance.now() - verificationStarted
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
          measureFrontier()
          yield { kind: 'incumbent', state: copyState(state) }
        }
      }
    }
    if (processed % progressEvery === 0) {
      measureFrontier()
      yield { kind: 'progress', state: copyState(state) }
      await new Promise<void>((resolve) => setTimeout(resolve, 0))
    }
  }
  measureFrontier()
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
