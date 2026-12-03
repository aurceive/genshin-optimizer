export type SearchAssignment = Record<string, string[]>

export type SearchEvaluation = {
  objective: number
  constraints: number[]
  feasible: boolean
}

export type SearchCounts = {
  generated: number
  rejected: number
  estimated: number
  verified: number
  infeasible: number
}

export type SearchEvent = {
  kind: 'incumbent' | 'progress' | 'finished'
  assignment: SearchAssignment
  evaluation: SearchEvaluation
  counts: SearchCounts
  reason?: 'neighborhood-exhausted' | 'budget' | 'cancelled'
}

export type NeighborhoodSearchOptions = {
  initial: SearchAssignment
  /** Artifact IDs, ordered by member and slot. */
  domains: Record<string, readonly (readonly string[])[]>
  check: (assignment: SearchAssignment) => readonly string[]
  /** Heuristic only: its ranking is not a bound and may miss improvements. */
  estimate: (assignment: SearchAssignment) => number
  verify: (assignment: SearchAssignment) => SearchEvaluation
  maxCandidates: number
  progressEvery: number
  includePairs?: boolean
  /** After an infeasible improvement, try one replacement for these members. */
  repairMembers?: readonly string[]
  /** Optional heuristic filter for repairs, not a feasibility proof. */
  isPromisingRepair?: (assignment: SearchAssignment) => boolean
  signal?: AbortSignal
}

function copyAssignment(assignment: SearchAssignment): SearchAssignment {
  return Object.fromEntries(
    Object.entries(assignment).map(([id, artifacts]) => [id, [...artifacts]])
  )
}

function* neighbors(
  assignment: SearchAssignment,
  domains: NeighborhoodSearchOptions['domains'],
  includePairs: boolean
): Generator<SearchAssignment> {
  const members = Object.keys(assignment)
  const used = new Set(Object.values(assignment).flat())

  for (const id of members) {
    const slots = assignment[id]
    for (let slot = 0; slot < slots.length; slot++) {
      for (const candidate of domains[id][slot]) {
        if (used.has(candidate)) continue
        const next = copyAssignment(assignment)
        next[id][slot] = candidate
        yield next
      }
    }
  }

  for (let i = 0; i < members.length; i++) {
    for (let j = i + 1; j < members.length; j++) {
      const a = members[i]
      const b = members[j]
      for (let slot = 0; slot < assignment[a].length; slot++) {
        const next = copyAssignment(assignment)
        ;[next[a][slot], next[b][slot]] = [next[b][slot], next[a][slot]]
        yield next
      }
    }
  }

  if (!includePairs) return
  function* transferNeighbors(recipient: string, donor: string, slot: number) {
    const transferred = assignment[donor][slot]
    if (!domains[recipient][slot].includes(transferred)) return
    for (const replacement of domains[donor][slot]) {
      if (used.has(replacement)) continue
      const next = copyAssignment(assignment)
      next[recipient][slot] = transferred
      next[donor][slot] = replacement
      yield next
    }
  }

  const pairs: { id: string; a: number; b: number; size: number }[] = []
  for (const id of members)
    for (let a = 0; a < assignment[id].length; a++) {
      for (let b = a + 1; b < assignment[id].length; b++)
        pairs.push({
          id,
          a,
          b,
          size: domains[id][a].length * domains[id][b].length,
        })
    }
  pairs.sort((a, b) => a.size - b.size)
  function* pairNeighbors({ id, a, b }: (typeof pairs)[number]) {
    for (const first of domains[id][a]) {
      if (used.has(first)) continue
      for (const second of domains[id][b]) {
        if (used.has(second) || first === second) continue
        const next = copyAssignment(assignment)
        next[id][a] = first
        next[id][b] = second
        yield next
      }
    }
  }
  const pending = pairs.map(pairNeighbors)
  for (const recipient of members)
    for (const donor of members) {
      if (recipient === donor) continue
      for (let slot = 0; slot < assignment[recipient].length; slot++)
        pending.push(transferNeighbors(recipient, donor, slot))
    }
  while (pending.length) {
    for (let i = 0; i < pending.length; ) {
      const step = pending[i].next()
      if (step.done) pending.splice(i, 1)
      else {
        yield step.value
        i++
      }
    }
  }
}

function* repairs(
  assignment: SearchAssignment,
  domains: NeighborhoodSearchOptions['domains'],
  members: readonly string[]
): Generator<SearchAssignment> {
  const used = new Set(Object.values(assignment).flat())
  for (const id of members) {
    if (!assignment[id] || !domains[id])
      throw new Error(`Unknown repair member ${id}`)
    for (let slot = 0; slot < assignment[id].length; slot++)
      for (const candidate of domains[id][slot]) {
        if (used.has(candidate)) continue
        const next = copyAssignment(assignment)
        next[id][slot] = candidate
        yield next
      }
  }
}

/**
 * Deterministic heuristic hill climbing. Only verified feasible improvements
 * are emitted; exhausted neighborhoods do not establish local optimality
 * because the estimate is not a certified bound.
 */
export async function* searchTeamNeighborhood(
  options: NeighborhoodSearchOptions
): AsyncGenerator<SearchEvent> {
  const { domains, check, estimate, verify, maxCandidates, progressEvery } =
    options
  if (!Number.isSafeInteger(maxCandidates) || maxCandidates <= 0)
    throw new Error('maxCandidates must be a positive safe integer')
  if (!Number.isSafeInteger(progressEvery) || progressEvery <= 0)
    throw new Error('progressEvery must be a positive safe integer')
  const initial = copyAssignment(options.initial)
  const slotCount = Object.values(initial)[0]?.length
  if (
    !Object.keys(initial).length ||
    !slotCount ||
    Object.keys(domains).length !== Object.keys(initial).length ||
    Object.entries(initial).some(
      ([id, slots]) =>
        slots.length !== slotCount ||
        !domains[id] ||
        domains[id].length !== slots.length
    )
  )
    throw new Error('Domains do not match the initial assignment')
  const violations = check(initial)
  if (violations.length)
    throw new Error(`Invalid initial assignment: ${violations.join(', ')}`)
  let best = initial
  let evaluation = verify(best)
  if (
    !evaluation.feasible ||
    !Number.isFinite(evaluation.objective) ||
    evaluation.constraints.some((value) => !Number.isFinite(value))
  )
    throw new Error('Initial assignment must have a finite feasible score')
  let bestEstimate = estimate(best)
  if (!Number.isFinite(bestEstimate))
    throw new Error('Initial estimate must be finite')
  const counts: SearchCounts = {
    generated: 0,
    rejected: 0,
    estimated: 0,
    verified: 1,
    infeasible: 0,
  }
  const event = (
    kind: SearchEvent['kind'],
    reason?: SearchEvent['reason']
  ): SearchEvent => ({
    kind,
    assignment: copyAssignment(best),
    evaluation: { ...evaluation, constraints: [...evaluation.constraints] },
    counts: { ...counts },
    ...(reason ? { reason } : {}),
  })
  yield event('incumbent')
  await new Promise<void>((resolve) => setTimeout(resolve, 0))

  let reason: NonNullable<SearchEvent['reason']> = 'neighborhood-exhausted'
  outer: while (true) {
    if (options.signal?.aborted) {
      reason = 'cancelled'
      break
    }
    const start = best
    let improved = false
    const root = {
      iterator: neighbors(start, domains, options.includePairs ?? false),
      repair: false,
    }
    const pending = [root]
    let rootTurn = true
    let repairCursor = 0
    while (pending.length) {
      const hasRoot = pending[0] === root
      const useRoot: boolean = hasRoot && (rootTurn || pending.length === 1)
      const repairOffset = hasRoot ? 1 : 0
      const cursor = useRoot
        ? 0
        : repairOffset + (repairCursor % (pending.length - repairOffset))
      const current = pending[cursor]
      const step = current.iterator.next()
      if (step.done) {
        pending.splice(cursor, 1)
        continue
      }
      const candidate = step.value
      if (options.signal?.aborted) {
        reason = 'cancelled'
        break outer
      }
      if (counts.generated >= maxCandidates) {
        reason = 'budget'
        break outer
      }
      counts.generated++
      if (check(candidate).length) counts.rejected++
      else {
        const score = estimate(candidate)
        counts.estimated++
        if (!Number.isFinite(score))
          throw new Error('Candidate estimate must be finite')
        if (
          score > bestEstimate &&
          (!current.repair || options.isPromisingRepair?.(candidate) !== false)
        ) {
          const result = verify(candidate)
          counts.verified++
          if (
            !Number.isFinite(result.objective) ||
            result.constraints.some((value) => !Number.isFinite(value))
          )
            throw new Error('Verified values must be finite')
          if (!result.feasible) {
            counts.infeasible++
            if (!current.repair && options.repairMembers?.length)
              pending.push({
                iterator: repairs(candidate, domains, options.repairMembers),
                repair: true,
              })
          } else if (result.objective > evaluation.objective) {
            best = candidate
            evaluation = result
            bestEstimate = score
            improved = true
            yield event('incumbent')
            await new Promise<void>((resolve) => setTimeout(resolve, 0))
          }
        }
      }
      if (counts.generated % progressEvery === 0) {
        yield event('progress')
        await new Promise<void>((resolve) => setTimeout(resolve, 0))
      }
      if (!useRoot) repairCursor++
      rootTurn = !useRoot
    }
    if (!improved) break
  }
  yield event('finished', reason)
}
