import { SandboxStorage } from '@genshin-optimizer/common/database'
import type { ArtifactSetKey } from '@genshin-optimizer/gi/consts'
import { allArtifactSlotKeys } from '@genshin-optimizer/gi/consts'
import { ArtCharDatabase } from '@genshin-optimizer/gi/db'
import {
  areArtifactSetDomainsPossible,
  exclusionToAllowed,
  isArtifactSetCombinationAllowed,
  supportedArtifactSetDomains,
} from '@genshin-optimizer/gi/solver'
import {
  createTeamCandidateEvaluator,
  resolveTeamTargetSpec,
  type TeamTargetSpec,
} from './teamCandidate'
import { dominanceKept, inputDirections } from './teamDominance'
import {
  artifactInputValues,
  compileTeamTargets,
  instantiateCompiled,
} from './teamExactExport'
import { createFrontSearch } from './teamFrontSearch'
import {
  BOUND_TOLERANCE,
  compileAffineTargets,
  compileIntervalTargets,
  createRegionBound,
} from './teamIntervalBound'
import {
  better,
  createLocalSearch,
  type LocalAssignment,
  type LocalScore,
  type LocalSearchModel,
} from './teamLocalSearch'
import { memberEnvelope } from './teamMemberEnvelope'
import {
  type RegionSearchOptions,
  type RegionSearchState,
  type RegionVariable,
  searchTeamRegions,
} from './teamRegionSearch'
import type { SearchAssignment } from './teamSearchTypes'
import {
  inferRequiredFourPieceSet,
  requiredFourPieceFrontier,
  supportedRequiredFourPieceDomains,
} from './teamTargetSetInference'

/** Search options prepared from the team; run them with `searchTeamRegions`. */
export type PreparedTeamSearch = {
  options: Omit<
    RegionSearchOptions,
    | 'maxRegions'
    | 'maxMs'
    | 'progressEvery'
    | 'signal'
    | 'resume'
    | 'metrics'
    | 'onVerified'
  >
  /** Numeric bound of the prepared search; absent for empty domains. */
  bound?: ReturnType<typeof createRegionBound>
  evaluator: ReturnType<typeof createTeamCandidateEvaluator>
  /** Local search for a starting record; absent for empty domains. */
  local?: {
    search: ReturnType<typeof createLocalSearch>
    memberCount: number
    toAssignment: (assign: LocalAssignment) => SearchAssignment
  }
}

/**
 * Whether every set-count input of the compiled targets is only compared with
 * 2 or 4 (`(x>=(2))` / `(x>=(4))` in the straight-line source).
 */
export function countsOnlyAtThresholds(compiled: {
  keys: readonly string[]
  source: string
}) {
  for (const m of compiled.source.matchAll(/const (x\d+)=v\[(\d+)\];/g)) {
    if (JSON.parse(compiled.keys[Number(m[2])])[1] !== 'artSet') continue
    const x = m[1]
    const uses = [
      ...compiled.source.matchAll(new RegExp(`\\b${x}\\b(?!=)`, 'g')),
    ].length
    const thresholds = [
      ...compiled.source.matchAll(
        new RegExp(`\\(${x}>=\\(([\\d.]+)\\)\\)`, 'g')
      ),
    ].map((t) => Number(t[1]))
    if (
      thresholds.length !== uses ||
      thresholds.some((t) => t !== 2 && t !== 4)
    )
      return false
  }
  // inputs read directly in expressions (not through a const) would be missed
  return !/v\[\d+\](?!;)/.test(
    compiled.source.replace(/const x\d+=v\[\d+\];/g, '')
  )
}

/** Time the local search may take before the covering search starts. */
export const LOCAL_SEARCH_MS = 120_000

/** Range of every compiled input over the teams that can matter. */
export type TeamEnvelope = { lo: Float64Array; hi: Float64Array }

export async function* runConstructiveTeamSearch(
  database: ArtCharDatabase,
  teamId: string,
  objective: TeamTargetSpec,
  constraints: { target: TeamTargetSpec; minimum: number }[],
  options: Pick<
    RegionSearchOptions,
    | 'maxRegions'
    | 'progressEvery'
    | 'signal'
    | 'resume'
    | 'metrics'
    | 'onVerified'
  > & {
    /** Milliseconds for the local search of a starting record; 0 skips it. */
    localSearchMs?: number
  }
) {
  const preparationStarted = options.metrics ? performance.now() : 0
  const prepared = await prepareConstructiveTeamSearch(
    database,
    teamId,
    objective,
    constraints
  )
  const seeds = await localSeeds(prepared, {
    ms: needsStartingRecord(options.resume)
      ? (options.localSearchMs ?? LOCAL_SEARCH_MS)
      : 0,
    signal: options.signal,
  })
  if (options.metrics)
    options.metrics.preparationMs += performance.now() - preparationStarted
  yield* searchTeamRegions({ ...prepared.options, ...options, seeds })
}

/** A resumed search keeps its record, and a finished one needs none. */
export const needsStartingRecord = (resume?: RegionSearchState) =>
  !resume || (!resume.best && resume.frontier.length > 0)

/** Starts that must end in the same best value before the search is content. */
const LOCAL_SEARCH_AGREEMENT = 3
/** Starts in a row without any team after which the search gives up. */
const LOCAL_SEARCH_FAILURES = 10

/** The best team over several starts, and whether more starts are worth it. */
export function createStartRecords<T>() {
  let best: { team: T; value: LocalScore } | undefined
  let failures = 0
  const ends: LocalScore[] = []
  return {
    /** Offer a team; true when it is the new best. */
    record(team: T, value: LocalScore) {
      if (!better(value, best?.value)) return false
      best = { team, value }
      return true
    },
    /** A start ran to its end with this value, or found no team. */
    finish(value: LocalScore | undefined) {
      if (value) ends.push(value)
      else failures++
    },
    get best() {
      return best
    },
    /** Finished starts that ended in the best value. */
    get agreement() {
      return best
        ? ends.filter((value) => !better(best!.value, value)).length
        : 0
    },
    get finished() {
      return ends.length + failures
    },
    get done() {
      return (
        this.agreement >= LOCAL_SEARCH_AGREEMENT ||
        (!ends.length && failures >= LOCAL_SEARCH_FAILURES)
      )
    },
  }
}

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
 * random teams. The selected builds are never read, so the same inventory and
 * targets give the same starts. Returns the value the start ended in; a start
 * cut short by `shouldStop` still reports its teams through `onRecord`.
 */
export async function runLocalStart(
  local: NonNullable<PreparedTeamSearch['local']>,
  seed: number,
  options: {
    shouldStop: () => boolean
    onRecord: (team: SearchAssignment, value: LocalScore) => void
    log?: (message: string) => void
  }
): Promise<LocalScore | undefined> {
  let last = performance.now()
  const result = await local.search.run(
    seed === 0
      ? Array.from({ length: local.memberCount }, () => undefined)
      : local.search.randomStart(seededRandom(seed)),
    {
      shouldStop: options.shouldStop,
      log: options.log,
      onRecord: (assign, value) =>
        options.onRecord(local.toAssignment(assign), value),
      yieldNow: async () => {
        const now = performance.now()
        if (now - last > 50) {
          await new Promise<void>((resolve) => setTimeout(resolve, 0))
          last = performance.now()
        }
        return options.shouldStop()
      },
    }
  )
  options.log?.(`start ${seed}: ${result?.value.objective}`)
  return result?.value
}

/**
 * Starting records from the local search (descent and kick-and-repair) within
 * a time budget; the region search verifies them before using any. It ends
 * once several starts agree on the best value, which is evidence of a good
 * record, not a proof.
 */
export async function localSeeds(
  prepared: PreparedTeamSearch,
  options: { ms: number; signal?: AbortSignal; log?: (message: string) => void }
): Promise<SearchAssignment[]> {
  const local = prepared.local
  if (!local || options.ms <= 0) return []
  const deadline = performance.now() + options.ms
  const shouldStop = () =>
    !!options.signal?.aborted || performance.now() > deadline
  const records = createStartRecords<SearchAssignment>()
  for (let seed = 0; !shouldStop() && !records.done; seed++) {
    const value = await runLocalStart(local, seed, {
      shouldStop,
      log: options.log,
      onRecord: (team, value) => {
        if (records.record(team, value))
          options.log?.(
            `start ${seed}: record ${value.objective} (deficit ${value.deficit})`
          )
      },
    })
    if (!shouldStop()) records.finish(value)
  }
  const best = records.best
  return best?.value.deficit === 0 ? [best.team] : []
}

/** The search's state before its first region, after checking `resume`. */
async function initialRegionState(
  options: Pick<
    RegionSearchOptions,
    'variables' | 'context' | 'initialFrontier' | 'trackCartesian' | 'verify'
  >,
  resume?: RegionSearchState
): Promise<RegionSearchState> {
  const stopped = new AbortController()
  stopped.abort()
  for await (const event of searchTeamRegions({
    ...options,
    setsPossible: () => true,
    candidateBounds: () => [], // no region is opened; saved bounds stay
    resume,
    signal: stopped.signal,
  }))
    if (event.kind === 'finished') return event.state
  throw new Error('Search did not report its initial state')
}

/**
 * Build the covering search of a team from a snapshot of the database: domains,
 * dominance, member envelopes, numeric bound, set propagation and ordering.
 */
export const prepareConstructiveTeamSearch = (
  ...problem: Parameters<typeof prepareTeamStarts>
): Promise<PreparedTeamSearch> => prepareTeamStarts(...problem).complete()

/**
 * The part of the preparation that the local search needs. `complete` adds the
 * rest: the member envelopes it computes can take far longer than everything
 * here, so threads that only run starts skip it.
 */
export function prepareTeamStarts(
  database: ArtCharDatabase,
  teamId: string,
  objective: TeamTargetSpec,
  constraints: { target: TeamTargetSpec; minimum: number }[]
): Pick<PreparedTeamSearch, 'evaluator' | 'local'> & {
  /**
   * The search before its first region. A saved state is checked: it must
   * belong to this problem, cover it without overlaps and have a valid record.
   */
  initialState: (resume?: RegionSearchState) => Promise<RegionSearchState>
  /**
   * The search over whole builds, for the teams of `local`; absent for empty
   * domains, undefined for targets it does not support.
   */
  fronts?: () => ReturnType<typeof createFrontSearch>
  /** The slow part of `complete`; equal in every thread, so one can share it. */
  envelope?: () => TeamEnvelope
  complete: (envelope?: TeamEnvelope) => Promise<PreparedTeamSearch>
} {
  const algorithm = 'constructive-regions-v5'
  const good = database.exportGOOD()
  delete good.teamOptimizerCheckpoints
  const snapshot = new ArtCharDatabase(database.dbIndex, new SandboxStorage({}))
  const imported = snapshot.importGOOD(good, false, false, true)
  if (
    imported.characters.invalid.length ||
    imported.weapons.invalid.length ||
    imported.artifacts.invalid.length
  )
    throw new Error('Failed to construct a valid team search snapshot')
  const evaluator = createTeamCandidateEvaluator(
    snapshot,
    teamId,
    objective,
    constraints
  )
  if (
    evaluator.members.some(({ teamCharId }) =>
      allArtifactSlotKeys.some(
        (slot) => evaluator.domains[teamCharId][slot].length === 0
      )
    )
  ) {
    const variables = evaluator.members.flatMap(({ teamCharId }) =>
      allArtifactSlotKeys.map((slot, index) => ({
        member: teamCharId,
        slot: index,
        candidates: evaluator.domains[teamCharId][slot]
          .map(({ id }) => id)
          .sort(),
      }))
    )
    const empty: PreparedTeamSearch = {
      evaluator,
      options: {
        variables,
        context: JSON.stringify({
          algorithm: 'empty-domain-v1',
          objective,
          constraints,
          exclusions: evaluator.setExclusions,
        }),
        setsPossible: () => true,
        verify: (assignment) => evaluator.evaluate(assignment),
        trackCartesian: true,
      },
    }
    return {
      evaluator,
      initialState: (resume) => initialRegionState(empty.options, resume),
      complete: async () => empty,
    }
  }
  const constrainedMembers = new Set(
    constraints.flatMap(({ target }) =>
      resolveTeamTargetSpec(target, evaluator.members).leaves.map(
        ({ teamCharId }) => teamCharId
      )
    )
  )
  const compiled = compileTeamTargets(snapshot, teamId, [
    objective,
    ...constraints.map(({ target }) => target),
  ])
  const evaluateTargets = instantiateCompiled(compiled.source)
  const keyIndex = new Map(compiled.keys.map((key, i) => [key, i]))
  const requiredFour = evaluator.members.map(({ teamCharId }) =>
    inferRequiredFourPieceSet(
      allArtifactSlotKeys.map(
        (slot) =>
          new Set(
            evaluator.domains[teamCharId][slot].map(({ setKey }) => setKey)
          )
      ),
      evaluator.setExclusions[teamCharId]
    )
  )
  const requiredByMember = new Map(
    evaluator.members.flatMap(({ teamCharId }, i) => {
      const required = requiredFour[i]
      return required ? [[teamCharId, required] as const] : []
    })
  )
  const variables: RegionVariable[] = []
  // Sparse contribution of each candidate: [compiled input index, value]
  const contributions: [number, number][][][] = []
  const reference = new Float64Array(compiled.keys.length)
  const setById = new Map<
    string,
    (typeof evaluator.domains)[string][(typeof allArtifactSlotKeys)[number]][number]['setKey']
  >()
  for (const { teamCharId } of evaluator.members) {
    allArtifactSlotKeys.forEach((slot, index) => {
      const artifacts = [...evaluator.domains[teamCharId][slot]].sort((a, b) =>
        a.id.localeCompare(b.id)
      )
      const values = artifacts.map((art) => {
        setById.set(art.id, art.setKey)
        return Object.entries(artifactInputValues(teamCharId, [art])).flatMap(
          ([key, value]): [number, number][] => {
            const index = keyIndex.get(key)
            return index !== undefined && value !== 0 ? [[index, value]] : []
          }
        )
      })
      if (values[0])
        for (const [index, value] of values[0]) reference[index] += value
      variables.push({
        member: teamCharId,
        slot: index,
        candidates: artifacts.map((art) => art.id),
        priority: constrainedMembers.has(teamCharId)
          ? 2
          : Object.keys(evaluator.setExclusions[teamCharId] ?? {}).length
            ? 1
            : 0,
      })
      contributions.push(values)
    })
  }

  // The reference is constructed from domain entries, not equipped builds.
  // Its scores only order choices; they are not bounds or feasibility checks.
  variables.forEach((variable, i) => {
    const baseline = contributions[i][0] ?? []
    const ranked = variable.candidates.map((id, j) => {
      const inputs = new Float64Array(reference)
      for (const [index, value] of baseline) inputs[index] -= value
      for (const [index, value] of contributions[i][j]) inputs[index] += value
      const result = evaluateTargets(inputs)
      const deficit = constraints.reduce(
        (sum, { minimum }, k) =>
          sum +
          Math.max(0, minimum - result[k + 1]) / Math.max(1, Math.abs(minimum)),
        0
      )
      return { id, deficit, objective: result[0] }
    })
    ranked.sort(
      (a, b) =>
        a.deficit - b.deficit ||
        b.objective - a.objective ||
        a.id.localeCompare(b.id)
    )
    variable.candidates = ranked.map(({ id }) => id)
  })

  for (const { teamCharId } of evaluator.members) {
    const exclusion = evaluator.setExclusions[teamCharId]
    const rainbow = exclusionToAllowed(exclusion?.rainbow)
    if (rainbow.has(3) || rainbow.has(5)) continue
    const memberVariables = variables.filter((v) => v.member === teamCharId)
    const ranks = new Map<string, number[]>()
    for (const variable of memberVariables) {
      const seen = new Set<string>()
      variable.candidates.forEach((id, rank) => {
        const set = setById.get(id)!
        if (seen.has(set)) return
        seen.add(set)
        const indices = ranks.get(set) ?? []
        indices.push(rank)
        ranks.set(set, indices)
      })
    }
    const preferred = [...ranks]
      .filter(
        ([set, indices]) =>
          indices.length >= 4 &&
          exclusionToAllowed(exclusion?.[set as keyof typeof exclusion]).has(4)
      )
      .map(([set, indices]) => ({
        set,
        rank: indices
          .sort((a, b) => a - b)
          .slice(0, 4)
          .reduce((a, b) => a + b, 0),
      }))
      .sort((a, b) => a.rank - b.rank || a.set.localeCompare(b.set))[0]?.set
    if (preferred)
      for (const variable of memberVariables)
        variable.candidates = [...variable.candidates].sort(
          (a, b) =>
            Number(setById.get(b) === preferred) -
            Number(setById.get(a) === preferred)
        )
  }
  for (const variable of variables) {
    const groups = new Map<string, string[]>()
    for (const id of variable.candidates) {
      const key = setById.get(id)
      if (!key) throw new Error(`Unknown artifact ${id}`)
      const group = groups.get(key) ?? []
      group.push(id)
      groups.set(key, group)
    }
    const orderedGroups = [...groups]
    const required = requiredByMember.get(variable.member)
    if (required)
      orderedGroups.sort(
        ([a], [b]) => Number(b === required) - Number(a === required)
      )
    variable.candidates = orderedGroups.flatMap(([, ids]) => ids)
    // Set-group splits only help members with set rules; for the others the
    // bound sees set bonuses through the set-count inputs anyway.
    variable.groups = Object.keys(
      evaluator.setExclusions[variable.member] ?? {}
    ).length
      ? orderedGroups.flatMap(([key, ids]) => ids.map(() => key))
      : undefined
  }

  const setFor = (id: string) => {
    const key = setById.get(id)
    if (!key) throw new Error(`Unknown artifact ${id}`)
    return key
  }
  const contributionsById = contributions.map((values, i) => {
    const original = [
      ...evaluator.domains[variables[i].member][
        allArtifactSlotKeys[variables[i].slot]
      ],
    ].sort((a, b) => a.id.localeCompare(b.id))
    return new Map(original.map((artifact, j) => [artifact.id, values[j]]))
  })
  const dense = contributionsById.map(
    (byId) =>
      new Map(
        [...byId].map(([id, values]) => {
          const vector = new Float64Array(compiled.keys.length)
          for (const [index, value] of values) vector[index] += value
          return [id, vector] as const
        })
      )
  )
  // Sound k-dominance: directions hold on the box of all reachable inputs.
  const boxLo = new Float64Array(compiled.keys.length)
  const boxHi = new Float64Array(compiled.keys.length)
  variables.forEach((variable, i) => {
    for (let k = 0; k < compiled.keys.length; k++) {
      let low = Number.POSITIVE_INFINITY
      let high = Number.NEGATIVE_INFINITY
      for (const id of variable.candidates) {
        const value = dense[i].get(id)![k]
        if (value < low) low = value
        if (value > high) high = value
      }
      boxLo[k] += low
      boxHi[k] += high
    }
  })
  const directions = inputDirections(
    compiled.nodes,
    compiled.keys,
    boxLo,
    boxHi
  )
  const keptCounts = variables.map((variable, i) => {
    const kept = dominanceKept({
      candidates: variable.candidates,
      vector: (id) => dense[i].get(id)!,
      // Set counts that the targets read are part of the vector. Without set
      // rules, other sets are interchangeable; otherwise keep the same set.
      group: Object.keys(evaluator.setExclusions[variable.member] ?? {}).length
        ? setFor
        : () => '',
      directions,
      required: evaluator.members.length,
    })
    const order = [
      ...variable.candidates.filter((id) => kept.has(id)),
      ...variable.candidates.filter((id) => !kept.has(id)),
    ]
    const groups = variable.groups
    if (groups) {
      const groupOf = new Map(
        variable.candidates.map((id, j) => [id, groups[j]])
      )
      variable.groups = order.map((id) => groupOf.get(id)!)
    }
    variable.candidates = order
    return kept.size
  })
  // Dominated candidates sit after the kept ones, outside every initial region.
  const initialFrontier = requiredFourPieceFrontier(
    variables.map((variable, i) => ({
      ...variable,
      candidates: variable.candidates.slice(0, keptCounts[i]),
      groups: variable.groups?.slice(0, keptCounts[i]),
    })),
    requiredByMember
  )
  // Sound per-member set propagation, cached by the per-slot set options.
  const setCaches = evaluator.members.map(
    () => new Map<string, readonly ReadonlySet<string>[] | undefined>()
  )
  const domainKeys = new WeakMap<ReadonlySet<string>, string>()
  function domainKey(domain: ReadonlySet<string>): string {
    let key = domainKeys.get(domain)
    if (key === undefined) {
      key = [...domain].sort().join()
      domainKeys.set(domain, key)
    }
    return key
  }
  function supportedMemberSets(
    memberIndex: number,
    initial: readonly ReadonlySet<string>[]
  ): readonly ReadonlySet<string>[] | undefined {
    const exclusion =
      evaluator.setExclusions[evaluator.members[memberIndex].teamCharId]
    if (!exclusion || !Object.keys(exclusion).length) return initial
    let sets = initial as Set<ArtifactSetKey>[]
    const required = requiredFour[memberIndex]
    if (required) {
      const supported = supportedRequiredFourPieceDomains(sets, required)
      if (!supported) return undefined
      sets = supported
    }
    const key = sets.map(domainKey).join('|')
    const cache = setCaches[memberIndex]
    if (!cache.has(key)) {
      if (cache.size >= 65536) cache.clear()
      cache.set(key, supportedArtifactSetDomains(sets, exclusion))
    }
    return cache.get(key)
  }
  const intervals = compileIntervalTargets(compiled.nodes, keyIndex)
  const memberCount = evaluator.members.length
  const pools = evaluator.members.map((_, mi) =>
    allArtifactSlotKeys.map((_, slot) => {
      const i = mi * allArtifactSlotKeys.length + slot
      // every candidate: the member step drops dominated ones itself,
      // knowing which artifacts the others hold
      return [...variables[i].candidates]
    })
  )
  const countInputs = evaluator.members.map(({ teamCharId }) =>
    compiled.keys.flatMap((key, input) => {
      const [id, kind, set] = JSON.parse(key)
      return id === teamCharId && kind === 'artSet'
        ? [
            {
              input,
              set: set as string,
              allowed: exclusionToAllowed(
                evaluator.setExclusions[teamCharId]?.[
                  set as keyof NonNullable<
                    (typeof evaluator.setExclusions)[string]
                  >
                ]
              ),
            },
          ]
        : []
    })
  )
  const model: LocalSearchModel = {
    pools,
    contribution: (mi, slot, id) => {
      const vector = dense[mi * allArtifactSlotKeys.length + slot].get(id)
      if (!vector) throw new Error('Missing candidate contribution')
      return vector
    },
    set: setFor,
    setRules: (mi) => {
      const exclusion =
        evaluator.setExclusions[evaluator.members[mi].teamCharId]
      return {
        allowed: (set) =>
          exclusionToAllowed(
            exclusion?.[set as keyof NonNullable<typeof exclusion>]
          ),
        rainbow: exclusionToAllowed(exclusion?.rainbow),
      }
    },
    setsAllowed: (mi, sets) =>
      isArtifactSetCombinationAllowed(
        sets as readonly ArtifactSetKey[],
        evaluator.setExclusions[evaluator.members[mi].teamCharId]
      ),
    evaluate: evaluateTargets,
    intervals,
    minima: constraints.map(({ minimum }) => minimum),
    inputCount: compiled.keys.length,
    countInputs: (mi) => countInputs[mi],
    thresholdCounts: countsOnlyAtThresholds(compiled),
    dominance: {
      directions,
      group: (mi, id) =>
        Object.keys(
          evaluator.setExclusions[evaluator.members[mi].teamCharId] ?? {}
        ).length
          ? setFor(id)
          : '',
    },
  }
  const local = {
    search: createLocalSearch(model),
    memberCount,
    toAssignment: (assign: LocalAssignment): SearchAssignment => {
      if (assign.length !== memberCount) throw new Error('Wrong team size')
      const result: SearchAssignment = Object.create(null)
      evaluator.members.forEach(({ teamCharId }, mi) => {
        result[teamCharId] = [...assign[mi]]
      })
      return result
    },
  }
  const identity = {
    variables,
    initialFrontier,
    trackCartesian: true,
    verify: (assignment: SearchAssignment) => evaluator.evaluate(assignment),
  }
  let context: Promise<string> | undefined
  return {
    evaluator,
    local,
    fronts: () => {
      const members = new Map(
        evaluator.members.map(({ teamCharId }, i) => [teamCharId, i])
      )
      return createFrontSearch(
        model,
        compiled.nodes,
        compiled.keys,
        (key) => members.get(JSON.parse(key)[0])!
      )
    },
    initialState: async (resume) =>
      initialRegionState(
        { ...identity, context: await (context ??= identify()) },
        resume
      ),
    envelope,
    complete,
  }

  // Member envelopes: exact extremes of each member's relevant inputs over its
  // builds that obey its set rules and can still meet every constraint.
  function envelope(): TeamEnvelope {
    const constraintFloors = constraints.map(
      ({ minimum }) =>
        minimum - BOUND_TOLERANCE * Math.max(1, Math.abs(minimum))
    )
    const envelopeLo = boxLo.slice()
    const envelopeHi = boxHi.slice()
    evaluator.members.forEach(({ teamCharId }, memberIndex) => {
      const memberInputs = compiled.keys.flatMap((key, k) =>
        JSON.parse(key)[0] === teamCharId ? [k] : []
      )
      const extremes = memberInputs.flatMap((input) => {
        const direction = directions[input]
        if (direction === 0) return []
        if (direction === 1) return [{ input, sign: 1 as const }]
        if (direction === -1) return [{ input, sign: -1 as const }]
        return [
          { input, sign: 1 as const },
          { input, sign: -1 as const },
        ]
      })
      if (!extremes.length) return
      const offset = memberIndex * allArtifactSlotKeys.length
      const lo = boxLo.slice()
      const hi = boxHi.slice()
      const results = memberEnvelope({
        slots: allArtifactSlotKeys.map((_, slot) =>
          variables[offset + slot].candidates.slice(
            0,
            keptCounts[offset + slot]
          )
        ),
        vector: (slot, id) => dense[offset + slot].get(id)!,
        set: setFor,
        supportedSets: (sets) => supportedMemberSets(memberIndex, sets),
        constraintsPossible: (memberLo, memberHi) => {
          for (const k of memberInputs) {
            lo[k] = memberLo[k]
            hi[k] = memberHi[k]
          }
          const out = intervals(lo, hi)
          // NaN compares false and keeps the build
          return constraintFloors.every((floor, c) => !(out[2 * c + 3] < floor))
        },
        countedSet: (input) => {
          const [, kind, key] = JSON.parse(compiled.keys[input])
          return kind === 'artSet' ? key : undefined
        },
        extremes,
        inputCount: compiled.keys.length,
      })
      for (const { input, sign, value } of results)
        if (sign === 1) envelopeHi[input] = Math.min(envelopeHi[input], value)
        else envelopeLo[input] = Math.max(envelopeLo[input], value)
    })
    return { lo: envelopeLo, hi: envelopeHi }
  }

  /** Hash of everything the targets and the domains depend on. */
  async function identify(): Promise<string> {
    if (!globalThis.crypto?.subtle)
      throw new Error('Web Crypto is required to identify the search input')
    const hash = await globalThis.crypto.subtle.digest(
      'SHA-256',
      new TextEncoder().encode(
        JSON.stringify({
          algorithm,
          compiled: { keys: compiled.keys, source: compiled.source },
          constraints,
          exclusions: evaluator.setExclusions,
          contributions,
          weaponIds: snapshot.teams
            .get(teamId)!
            .loadoutData.map((loadout) =>
              loadout ? snapshot.teams.getLoadoutWeaponId(loadout) : undefined
            ),
        })
      )
    )
    return Array.from(new Uint8Array(hash))
      .map((byte) => byte.toString(16).padStart(2, '0'))
      .join('')
  }

  async function complete(
    ranges: TeamEnvelope = envelope()
  ): Promise<PreparedTeamSearch> {
    const statInputs = compiled.keys.flatMap((key, k) =>
      JSON.parse(key)[1] === 'art' ? [k] : []
    )
    const contributed = contributions.map((values) => [
      ...new Set(values.flatMap((value) => value.map(([index]) => index))),
    ])
    const bound = createRegionBound({
      intervals,
      inputCount: compiled.keys.length,
      contribution: (i, id) => {
        const vector = dense[i].get(id)
        if (!vector) throw new Error('Missing candidate contribution')
        return vector
      },
      contributes: (i) => contributed[i],
      minima: constraints.map(({ minimum }) => minimum),
      envelope: ranges,
      // stats are linearized; set counts stay intervals (their bonuses jump)
      affine: compileAffineTargets(
        compiled.nodes,
        keyIndex,
        new Set(statInputs)
      ),
      linearized: statInputs,
    })
    // Branch where the bound discriminates most: the variable whose candidates'
    // objective bounds spread widest, so the rest of its domain tightens soonest.
    function selectVariable(
      domains: readonly (readonly string[])[],
      offered: readonly number[]
    ) {
      let best = offered[0]
      let bestSpread = Number.NEGATIVE_INFINITY
      for (const i of offered) {
        let high = Number.NEGATIVE_INFINITY
        let low = Number.POSITIVE_INFINITY
        for (const value of bound.upperBounds(domains, i).values()) {
          if (value > high) high = value
          if (value < low) low = value
        }
        const spread = high - low
        if (spread > bestSpread) {
          best = i
          bestSpread = spread
        }
      }
      return best
    }
    // Best-first: the candidate with the highest objective bound; ties keep the
    // static order, which ranks candidates at a reference point from the domains.
    function selectCandidate(
      domains: readonly (readonly string[])[],
      i: number
    ) {
      const bounds = bound.upperBounds(domains, i)
      let best: string | undefined
      let bestBound = Number.NEGATIVE_INFINITY
      for (const id of domains[i]) {
        const value = bounds.get(id)!
        const score = Number.isNaN(value) ? Number.POSITIVE_INFINITY : value
        if (best === undefined || score > bestBound) {
          best = id
          bestBound = score
        }
      }
      if (best === undefined)
        throw new Error('Cannot select from an empty domain')
      return best
    }
    // Domains that propagation leaves alone keep their array.
    const domainSets = new WeakMap<
      readonly string[],
      ReadonlySet<ArtifactSetKey>
    >()
    function setsOf(domain: readonly string[]): ReadonlySet<ArtifactSetKey> {
      let sets = domainSets.get(domain)
      if (!sets) {
        sets = new Set(domain.map(setFor))
        domainSets.set(domain, sets)
      }
      return sets
    }
    function setsPossible(domains: readonly (readonly string[])[]): boolean {
      return evaluator.members.every(({ teamCharId }, memberIndex) => {
        const sets = allArtifactSlotKeys.map((_, slot) =>
          setsOf(domains[memberIndex * allArtifactSlotKeys.length + slot])
        )
        const exclusion = evaluator.setExclusions[teamCharId]
        return areArtifactSetDomainsPossible(sets, exclusion)
      })
    }
    function propagateSets(domains: readonly (readonly string[])[]) {
      const result = [...domains]
      for (const memberIndex of evaluator.members.keys()) {
        const offset = memberIndex * allArtifactSlotKeys.length
        const supported = supportedMemberSets(
          memberIndex,
          allArtifactSlotKeys.map((_, slot) => setsOf(domains[offset + slot]))
        )
        if (!supported) return undefined
        for (let slot = 0; slot < allArtifactSlotKeys.length; slot++) {
          const domain = domains[offset + slot]
          if ([...setsOf(domain)].some((set) => !supported[slot].has(set)))
            result[offset + slot] = domain.filter((id) =>
              supported[slot].has(setFor(id))
            )
        }
      }
      return result
    }
    return {
      evaluator,
      bound,
      local,
      options: {
        ...identity,
        context: await (context ??= identify()),
        setsPossible,
        propagateAllDifferent: true,
        propagateSets,
        propagateBound: bound.propagate,
        candidateBounds: bound.candidateBounds,
        adaptiveVariableOrdering: true,
        selectVariable,
        selectCandidate,
      },
    }
  }
}
