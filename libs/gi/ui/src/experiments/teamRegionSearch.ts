import { matchingSupportedDomains } from './teamConstraintPropagation'
import { BOUND_TOLERANCE } from './teamIntervalBound'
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
  boundRejected?: number
  boundPrunedItems?: number
}

export type RegionSearchState = {
  domains: string
  frontier: SearchRegion[]
  /**
   * For each frontier region, a value no better team inside it can exceed
   * (`UNKNOWN_BOUND` when none is known). Present when the search has
   * `candidateBounds`.
   */
  bounds?: number[]
  counts: RegionSearchCounts
  accounting?: {
    total: string
    checked: string
    excluded: string
    remaining: string
  }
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
  boundMs: number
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
    boundMs: 0,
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
  /**
   * Optional numeric propagation. Must keep every choice that can complete to
   * a feasible team whose objective exceeds the incumbent by more than the
   * caller's tolerance; returning undefined excludes the whole region.
   */
  propagateBound?: (
    domains: readonly (readonly string[])[],
    incumbent: number | undefined
  ) => readonly (readonly string[])[] | undefined
  /**
   * Objective upper bound of each candidate of each variable, given domains
   * that propagation left unchanged. With it, every open region carries an
   * upper bound, regions that cannot beat the incumbent are closed without
   * being opened, and the region with the highest bound is searched first, so
   * the proven limit of any better team falls as fast as possible.
   */
  candidateBounds?: (
    domains: readonly (readonly string[])[]
  ) => readonly ReadonlyMap<string, number>[]
  /**
   * Searching the highest bound first opens about two regions for each one
   * closed. From this many open regions on, the lowest bound goes first
   * instead: those regions are the soonest closed.
   */
  frontierLimit?: number
  adaptiveVariableOrdering?: boolean
  trackCartesian?: boolean
  /** Caller proves that omitted initial points cannot form a valid team. */
  initialFrontier?: readonly SearchRegion[]
  /** Orders branches only; it must return one of the offered variables. */
  selectVariable?: (
    domains: readonly (readonly string[])[],
    offered: readonly number[]
  ) => number
  /** Orders branches only; it must return an item in the selected domain. */
  selectCandidate?: (
    domains: readonly (readonly string[])[],
    variable: number
  ) => string
  metrics?: RegionSearchMetrics
  onVerified?: (
    assignment: SearchAssignment,
    evaluation: SearchEvaluation
  ) => void
  verify: (assignment: SearchAssignment) => SearchEvaluation
  /**
   * Teams proposed by a heuristic (e.g. local search). Each is verified; a
   * feasible one better than the current best becomes the incumbent before
   * the first region, so bounds prune with it from the start.
   */
  seeds?: readonly SearchAssignment[]
  /** Stop after this many regions or milliseconds; by default never. */
  maxRegions?: number
  maxMs?: number
  progressEvery?: number
  signal?: AbortSignal
  resume?: RegionSearchState
}

const PAUSE_EVERY_MS = 100

/** Keeps a saved search well inside the browser's storage. */
export const FRONTIER_LIMIT = 5000

/** Bound of a region that nothing is known about; finite, so JSON keeps it. */
export const UNKNOWN_BOUND = Number.MAX_VALUE

/** A short decimal not below `value`, so saved bounds stay bounds. */
function roundUp(value: number): number {
  if (!(value < UNKNOWN_BOUND)) return UNKNOWN_BOUND // also NaN
  if (value === Number.NEGATIVE_INFINITY) return -UNKNOWN_BOUND
  const rounded = Number((value + Math.abs(value) * 1e-6).toPrecision(7))
  return Number.isFinite(rounded) ? rounded : UNKNOWN_BOUND
}

/** The value a team must exceed to count as better than `incumbent`. */
export const improvementThreshold = (incumbent: number | undefined) =>
  incumbent === undefined
    ? Number.NEGATIVE_INFINITY
    : incumbent + BOUND_TOLERANCE * Math.abs(incumbent)

/**
 * The value that no team of the problem exceeds (up to the tolerance), or
 * undefined while some open region has no bound yet.
 */
export function provenLimit(
  state: Pick<RegionSearchState, 'best' | 'bounds' | 'frontier'>
): number | undefined {
  let limit = state.best?.evaluation.objective ?? Number.NEGATIVE_INFINITY
  if (state.bounds?.length !== state.frontier.length && state.frontier.length)
    return undefined
  for (const bound of state.bounds ?? []) if (bound > limit) limit = bound
  return Number.isFinite(limit) && limit < UNKNOWN_BOUND ? limit : undefined
}

/** Position of the highest or lowest bound; the newest region wins ties. */
export function extremeBound(bounds: readonly number[], lowest: boolean) {
  let found = bounds.length - 1
  for (let i = found - 1; i >= 0; i--)
    if (lowest ? bounds[i] < bounds[found] : bounds[i] > bounds[found])
      found = i
  return found
}

function copyState(state: RegionSearchState): RegionSearchState {
  return {
    domains: state.domains,
    frontier: state.frontier.map((region) =>
      region.map(([start, end]) => [start, end])
    ),
    ...(state.bounds && { bounds: [...state.bounds] }),
    counts: { ...state.counts },
    ...(state.accounting && { accounting: { ...state.accounting } }),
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

/** `regionsOverlap` for regions that are already validated; a hot loop. */
function overlap(a: SearchRegion, b: SearchRegion): boolean {
  for (let i = 0; i < a.length; i++)
    if (Math.max(a[i][0], b[i][0]) >= Math.min(a[i][1], b[i][1])) return false
  return true
}

/** For each domain, how many of its items also occur in another domain. */
function sharedCandidates(domains: readonly (readonly string[])[]): number[] {
  const owners = new Map<string, number>()
  for (const domain of domains)
    for (const id of domain) owners.set(id, (owners.get(id) ?? 0) + 1)
  return domains.map(
    (domain) => domain.filter((id) => owners.get(id)! > 1).length
  )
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
  const {
    variables,
    maxRegions = Number.MAX_SAFE_INTEGER,
    maxMs = Number.POSITIVE_INFINITY,
    progressEvery = Number.MAX_SAFE_INTEGER,
    candidateBounds,
    frontierLimit = FRONTIER_LIMIT,
  } = options
  if (!Number.isSafeInteger(maxRegions) || maxRegions <= 0)
    throw new Error('maxRegions must be a positive safe integer')
  if (!Number.isSafeInteger(progressEvery) || progressEvery <= 0)
    throw new Error('progressEvery must be a positive safe integer')
  const space = createSearchSpace(variables, options.context)
  const indices = variables.map(
    ({ candidates }) => new Map(candidates.map((id, i) => [id, i]))
  )
  const domains = space.identity
  const initialFrontier = options.initialFrontier?.map((region) =>
    region.map(([start, end]) => [start, end] as SearchRange)
  ) ?? [
    variables.map(({ candidates }) => [0, candidates.length] as SearchRange),
  ]
  if (options.initialFrontier && !options.trackCartesian)
    throw new Error('Initial frontier requires Cartesian accounting')
  let initialRemaining = BigInt(0)
  for (const [i, region] of initialFrontier.entries()) {
    space.validateRegion(region)
    initialRemaining += space.regionSize(region)
    for (let j = 0; j < i; j++)
      if (space.regionsOverlap(region, initialFrontier[j]))
        throw new Error('Overlapping initial Cartesian frontier')
  }
  if (initialRemaining > space.total)
    throw new Error('Invalid initial Cartesian frontier')
  const state: RegionSearchState = options.resume
    ? copyState(options.resume)
    : {
        domains,
        frontier: initialFrontier,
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
          ...(options.propagateBound
            ? { boundRejected: 0, boundPrunedItems: 0 }
            : {}),
        },
        ...(options.trackCartesian && {
          accounting: {
            total: space.total.toString(),
            checked: '0',
            excluded: (space.total - initialRemaining).toString(),
            remaining: initialRemaining.toString(),
          },
        }),
      }
  if (state.domains !== domains) throw new Error('Search domains changed')
  if (!candidateBounds) delete state.bounds
  else {
    state.bounds ??= state.frontier.map(() => UNKNOWN_BOUND)
    if (
      state.bounds.length !== state.frontier.length ||
      state.bounds.some((bound) => !Number.isFinite(bound))
    )
      throw new Error('Invalid frontier bounds')
  }
  for (const region of state.frontier) space.validateRegion(region)
  if (options.trackCartesian) {
    const accounting = state.accounting
    if (
      !accounting ||
      Object.values(accounting).some(
        (value) => !/^(0|[1-9]\d*)$/.test(value)
      ) ||
      BigInt(accounting.total) !== space.total ||
      BigInt(accounting.checked) !== BigInt(state.counts.verified) ||
      BigInt(accounting.checked) +
        BigInt(accounting.excluded) +
        BigInt(accounting.remaining) !==
        space.total ||
      state.frontier.reduce(
        (sum, region) => sum + space.regionSize(region),
        BigInt(0)
      ) !== BigInt(accounting.remaining)
    )
      throw new Error('Invalid Cartesian accounting')
    if (options.resume)
      for (let i = 0; i < state.frontier.length; i++)
        for (let j = i + 1; j < state.frontier.length; j++)
          if (overlap(state.frontier[i], state.frontier[j]))
            throw new Error('Overlapping Cartesian frontier')
  } else if (state.accounting)
    throw new Error('Unexpected Cartesian accounting')
  function closeRegion(kind: 'checked' | 'excluded', size: bigint) {
    const accounting = state.accounting
    if (!accounting) return
    accounting[kind] = (BigInt(accounting[kind]) + size).toString()
    accounting.remaining = (BigInt(accounting.remaining) - size).toString()
  }
  /** Closes the open regions that cannot beat the current best. */
  function closeBeaten() {
    const { bounds } = state
    if (!bounds || !state.best) return
    const threshold = improvementThreshold(state.best.evaluation.objective)
    const open = bounds.map((bound) => bound > threshold)
    state.frontier = state.frontier.filter((region, i) => {
      if (!open[i]) closeRegion('excluded', space.regionSize(region))
      return open[i]
    })
    state.bounds = bounds.filter((_, i) => open[i])
  }
  function take(): { region: SearchRegion; bound: number } {
    const { frontier, bounds } = state
    if (!bounds)
      return {
        region:
          state.counts.regions % 256 === 255
            ? frontier.shift()!
            : frontier.pop()!,
        bound: UNKNOWN_BOUND,
      }
    const i = extremeBound(bounds, frontier.length >= frontierLimit)
    return {
      region: frontier.splice(i, 1)[0],
      bound: bounds.splice(i, 1)[0],
    }
  }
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
  for (const seed of options.seeds ?? []) {
    const verificationStarted = options.metrics ? performance.now() : 0
    const evaluation = options.verify(seed)
    if (options.metrics)
      options.metrics.verificationMs += performance.now() - verificationStarted
    if (
      evaluation.feasible &&
      Number.isFinite(evaluation.objective) &&
      (!state.best || evaluation.objective > state.best.evaluation.objective)
    ) {
      state.best = {
        assignment: Object.fromEntries(
          Object.entries(seed).map(([id, arts]) => [id, [...arts]])
        ),
        evaluation: { ...evaluation, constraints: [...evaluation.constraints] },
      }
      measureFrontier()
      yield { kind: 'incumbent', state: copyState(state) }
    }
  }

  closeBeaten()
  let processed = 0
  const started = performance.now()
  let paused = started
  while (
    state.frontier.length &&
    processed < maxRegions &&
    (processed === 0 || performance.now() - started < maxMs) &&
    !options.signal?.aborted
  ) {
    const { region, bound: regionBound } = take()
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
    let rejected: 'incompatible' | 'setRejected' | 'boundRejected' | undefined =
      duplicate ? 'incompatible' : undefined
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
          if (supported[i] === available[i]) continue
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
          if (domain === available[i]) return domain
          const keep = new Set(domain)
          return available[i].filter((id) => keep.has(id))
        })
      }
      if (options.propagateBound) {
        const boundStarted = options.metrics ? performance.now() : 0
        const supported = options.propagateBound(
          available,
          state.best?.evaluation.objective
        )
        if (options.metrics)
          options.metrics.boundMs += performance.now() - boundStarted
        if (!supported || supported.some((domain) => !domain.length)) {
          rejected = 'boundRejected'
          break
        }
        if (supported.length !== available.length)
          throw new Error(
            'Bound propagation returned the wrong number of domains'
          )
        const pruned = supported.map((domain, i) => {
          if (domain === available[i]) return domain
          const keep = new Set(domain)
          const before = new Set(available[i])
          if (
            keep.size !== domain.length ||
            domain.some((id) => !before.has(id))
          )
            throw new Error('Bound propagation returned an invalid domain')
          return available[i].filter((id) => keep.has(id))
        })
        state.counts.boundPrunedItems =
          (state.counts.boundPrunedItems ?? 0) +
          available.reduce(
            (total, domain, i) => total + domain.length - pruned[i].length,
            0
          )
        available = pruned
      }
      if (available.every((domain, i) => domain.length === previousSizes[i]))
        break
    }
    if (rejected) {
      state.counts[rejected] = (state.counts[rejected] ?? 0) + 1
      closeRegion('excluded', space.regionSize(region))
    } else {
      const competition = options.adaptiveVariableOrdering
        ? sharedCandidates(available)
        : undefined
      let choices = region
        .map(([start, end], i) => ({ i, size: end - start }))
        .filter(({ size }) => size > 1)
        .sort(
          (a, b) =>
            (variables[b.i].priority ?? 0) - (variables[a.i].priority ?? 0) ||
            available[a.i].length - available[b.i].length ||
            (competition ? competition[b.i] - competition[a.i] : 0) ||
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
        let i = choices[0].i
        if (options.selectVariable && choices.length > 1) {
          const offered = choices.map((choice) => choice.i)
          i = options.selectVariable(available, offered)
          if (!offered.includes(i))
            throw new Error('Variable selector returned an invalid variable')
        }
        const [start, end] = region[i]
        let choice: number
        if (options.selectCandidate) {
          const candidate = options.selectCandidate(available, i)
          const index = indices[i].get(candidate)
          if (index === undefined || !available[i].includes(candidate))
            throw new Error('Branch selector returned an invalid candidate')
          choice = index
        } else {
          choice =
            options.propagateAllDifferent || options.propagateSets
              ? indices[i].get(available[i][0])!
              : start
        }
        let boundary = choice + 1
        if (grouped.length) {
          state.counts.groupSplits = (state.counts.groupSplits ?? 0) + 1
          const groups = variables[i].groups!
          while (boundary < end && groups[boundary] === groups[choice])
            boundary++
        }
        const bounds = candidateBounds?.(available)
        let upper = regionBound
        for (const values of bounds ?? []) {
          let highest = Number.NEGATIVE_INFINITY
          for (const value of values.values())
            if (!(value <= highest))
              highest = Number.isNaN(value) ? UNKNOWN_BOUND : value
          upper = Math.min(upper, roundUp(highest))
        }
        const threshold = improvementThreshold(state.best?.evaluation.objective)
        /** Opens the part of the region where variable i lies in the range. */
        const open = (from: number, to: number) => {
          const child = region.map((range) => [...range] as SearchRange)
          child[i] = [from, to]
          if (bounds) {
            // candidates that propagation removed lead to no better team
            let highest = Number.NEGATIVE_INFINITY
            for (const id of available[i]) {
              const index = indices[i].get(id)!
              if (index < from || index >= to) continue
              const value = bounds[i].get(id)!
              if (!(value <= highest))
                highest = Number.isNaN(value) ? UNKNOWN_BOUND : value
            }
            const bound = Math.min(upper, roundUp(highest))
            if (bound <= threshold || highest === Number.NEGATIVE_INFINITY) {
              closeRegion('excluded', space.regionSize(child))
              return
            }
            state.bounds!.push(bound)
          }
          state.frontier.push(child)
        }
        if (boundary < end) open(boundary, end)
        if (
          (options.selectCandidate || options.trackCartesian) &&
          start < choice
        )
          open(start, choice)
        open(choice, boundary)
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
        closeRegion('checked', space.regionSize(region))
        if (options.onVerified)
          options.onVerified(
            Object.fromEntries(
              Object.entries(assignment).map(([id, arts]) => [id, [...arts]])
            ),
            { ...evaluation, constraints: [...evaluation.constraints] }
          )
        if (!evaluation.feasible) state.counts.infeasible++
        else if (
          !state.best ||
          evaluation.objective > state.best.evaluation.objective
        ) {
          state.best = { assignment, evaluation }
          closeBeaten()
          measureFrontier()
          yield { kind: 'incumbent', state: copyState(state) }
        }
      }
    }
    if (processed % progressEvery === 0) {
      measureFrontier()
      yield { kind: 'progress', state: copyState(state) }
    }
    // let the thread take a cancellation even when regions are slow
    if (
      processed % progressEvery === 0 ||
      performance.now() - paused > PAUSE_EVERY_MS
    ) {
      await new Promise<void>((resolve) => setTimeout(resolve, 0))
      paused = performance.now()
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
