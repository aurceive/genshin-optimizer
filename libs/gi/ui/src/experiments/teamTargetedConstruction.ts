import { allArtifactSlotKeys } from '@genshin-optimizer/gi/consts'
import type { ArtCharDatabase, ICachedArtifact } from '@genshin-optimizer/gi/db'
import {
  areArtifactSetDomainsPossible,
  exclusionToAllowed,
} from '@genshin-optimizer/gi/solver'
import { createTeamCandidateEvaluator } from './teamCandidate'
import {
  artifactInputKey,
  artifactInputValues,
  evaluateDependencyGraph,
  extractTeamDependencyGraph,
  type TeamGraphTarget,
} from './teamDependencyGraph'
import { collectRootDependencies } from './teamGraphAnalysis'
import type { SearchAssignment, SearchEvaluation } from './teamSearchTypes'
import { type BeamVariable, constructTeamBeam } from './teamTargetBeam'

type Candidate = {
  id: string
  setKey: ICachedArtifact['setKey']
  values: Record<string, number>
}

type TargetOptions = {
  width: number
  perParent: number
  maxCandidatesPerSlot: number
  objectiveSetPlan?: number
  objectivePairPlan?: number
  memberOrder?: 'constraint-first' | 'objective-first' | 'support-first'
  projection?: 'average' | 'ranked'
  rounds?: number
  rotateOrders?: boolean
  onStep?: (step: number, retained: number) => void
  onRound?: (round: number, best: number | undefined) => void
  onVerified?: (
    assignment: SearchAssignment,
    evaluation: SearchEvaluation
  ) => void
}

/**
 * Bounded candidate proposal, not a covering search. Rankings use a graph
 * projection with averaged unassigned artifacts and may discard solutions.
 */
export async function constructTargetCandidates(
  database: ArtCharDatabase,
  teamId: string,
  objective: TeamGraphTarget,
  constraints: { target: TeamGraphTarget; minimum: number }[],
  options: TargetOptions
) {
  const rounds = options.rounds ?? 1
  if (!Number.isSafeInteger(rounds) || rounds <= 0)
    throw new Error('Round count must be a positive safe integer')
  let context: SearchAssignment | undefined
  let result: Awaited<ReturnType<typeof constructTargetRound>> | undefined
  let first: Awaited<ReturnType<typeof constructTargetRound>> | undefined
  let plan:
    | { four: Candidate['setKey'] }
    | { pair: [Candidate['setKey'], Candidate['setKey']] }
    | undefined
  let best:
    | { assignment: SearchAssignment; evaluation: SearchEvaluation }
    | undefined
  let proposed = 0
  const orders = [
    'constraint-first',
    'objective-first',
    'support-first',
  ] as const
  const firstOrder = orders.indexOf(options.memberOrder ?? 'constraint-first')
  for (let round = 0; round < rounds; round++) {
    result = await constructTargetRound(
      database,
      teamId,
      objective,
      constraints,
      options.rotateOrders
        ? {
            ...options,
            memberOrder: orders[(firstOrder + round) % orders.length],
          }
        : options,
      context,
      plan
    )
    first ??= result
    if (round === 0 && options.objectiveSetPlan !== undefined)
      plan = { four: result.plans[options.objectiveSetPlan].set }
    if (round === 0 && options.objectivePairPlan !== undefined)
      plan = { pair: result.pairPlans[options.objectivePairPlan].sets }
    proposed += result.proposed
    options.onRound?.(round + 1, result.best?.evaluation.objective)
    if (!result.best) break
    if (!best || result.best.evaluation.objective > best.evaluation.objective)
      best = result.best
    context = result.best.assignment
  }
  if (!result || !first) throw new Error('No target-search round')
  return {
    ...result,
    plans: first.plans,
    pairPlans: first.pairPlans,
    best,
    proposed,
  }
}

async function constructTargetRound(
  database: ArtCharDatabase,
  teamId: string,
  objective: TeamGraphTarget,
  constraints: { target: TeamGraphTarget; minimum: number }[],
  options: TargetOptions,
  context?: SearchAssignment,
  plan?:
    | { four: Candidate['setKey'] }
    | { pair: [Candidate['setKey'], Candidate['setKey']] }
) {
  if (
    !Number.isSafeInteger(options.maxCandidatesPerSlot) ||
    options.maxCandidatesPerSlot <= 0
  )
    throw new Error('Candidate limit must be a positive safe integer')
  const evaluator = createTeamCandidateEvaluator(
    database,
    teamId,
    objective,
    constraints
  )
  const graph = extractTeamDependencyGraph(database, teamId, [
    objective,
    ...constraints.map(({ target }) => target),
  ])
  const graphKeys = new Set(graph.dynamicKeys)
  const orderedMembers = [...evaluator.members].sort((a, b) => {
    const priority = (id: string) => {
      const constrained = constraints.some(
        ({ target }) => target.teamCharId === id
      )
      const target = objective.teamCharId === id
      if (options.memberOrder === 'objective-first')
        return target ? 2 : constrained ? 1 : 0
      if (options.memberOrder === 'support-first')
        return !target && !constrained ? 2 : target ? 1 : 0
      return constrained ? 2 : target ? 1 : 0
    }
    return priority(b.teamCharId) - priority(a.teamCharId)
  })
  const variables: BeamVariable<Candidate>[] = orderedMembers.flatMap(
    ({ teamCharId }) =>
      allArtifactSlotKeys.map((slot, index) => ({
        member: teamCharId,
        slot: index,
        candidates: [...evaluator.domains[teamCharId][slot]]
          .sort((a, b) => a.id.localeCompare(b.id))
          .map((artifact) => ({
            id: artifact.id,
            setKey: artifact.setKey,
            values: Object.fromEntries(
              Object.entries(
                artifactInputValues(teamCharId, [artifact])
              ).filter(([key, value]) => graphKeys.has(key) && value !== 0)
            ),
          })),
      }))
  )
  if (variables.some(({ candidates }) => !candidates.length))
    throw new Error('Target search has an empty artifact domain')
  const preferredFour = new Map<string, ICachedArtifact['setKey']>()
  for (const { teamCharId } of orderedMembers) {
    const exclusion = evaluator.setExclusions[teamCharId]
    const rainbow = exclusionToAllowed(exclusion?.rainbow)
    if (rainbow.has(3) || rainbow.has(5)) continue
    const slots = variables.filter(({ member }) => member === teamCharId)
    const sets = new Set(
      slots.flatMap(({ candidates }) => candidates.map(({ setKey }) => setKey))
    )
    const exclusions = new Map<string, (2 | 4)[]>(
      Object.entries(exclusion ?? {})
    )
    const four = [...sets].filter(
      (set) =>
        exclusionToAllowed(exclusions.get(set)).has(4) &&
        slots.filter(({ candidates }) =>
          candidates.some(({ setKey }) => setKey === set)
        ).length >= 4
    )
    if (four.length === 1) preferredFour.set(teamCharId, four[0])
  }
  const averages = variables.map(({ candidates, member, slot }) => {
    if (context) {
      const selected = candidates.find(
        ({ id }) => id === context[member]?.[slot]
      )
      if (!selected) throw new Error('Generated context is outside the domain')
      return { ...selected.values }
    }
    const values: Record<string, number> = {}
    for (const candidate of candidates)
      for (const [key, value] of Object.entries(candidate.values))
        values[key] = (values[key] ?? 0) + value / candidates.length
    return values
  })
  const reference = Object.fromEntries(graph.dynamicKeys.map((key) => [key, 0]))
  for (const average of averages)
    for (const [key, value] of Object.entries(average)) reference[key] += value

  const objectiveSlots = variables.filter(
    ({ member }) => member === objective.teamCharId
  )
  const objectiveExclusions = new Map<string, (2 | 4)[]>(
    Object.entries(evaluator.setExclusions[objective.teamCharId] ?? {})
  )
  const objectiveDependencies = new Set(
    collectRootDependencies(graph)[0].dynamicKeys
  )
  const objectiveSets = new Set(
    objectiveSlots.flatMap(({ candidates }) =>
      candidates.map(({ setKey }) => setKey)
    )
  )
  const plans = [...objectiveSets]
    .filter(
      (set) =>
        objectiveDependencies.has(
          artifactInputKey(objective.teamCharId, 'artSet', set)
        ) &&
        exclusionToAllowed(objectiveExclusions.get(set)).has(4) &&
        objectiveSlots.filter(({ candidates }) =>
          candidates.some(({ setKey }) => setKey === set)
        ).length >= 4
    )
    .map((set) => {
      const inputs = { ...reference }
      for (const candidate of objectiveSets) {
        const key = artifactInputKey(objective.teamCharId, 'artSet', candidate)
        if (key in inputs) inputs[key] = candidate === set ? 4 : 0
      }
      return { set, score: evaluateDependencyGraph(graph, inputs)[0] }
    })
    .sort((a, b) => b.score - a.score || a.set.localeCompare(b.set))
  const pairSets = [...objectiveSets].filter(
    (set) =>
      objectiveDependencies.has(
        artifactInputKey(objective.teamCharId, 'artSet', set)
      ) && exclusionToAllowed(objectiveExclusions.get(set)).has(2)
  )
  const pairPlans: {
    sets: [Candidate['setKey'], Candidate['setKey']]
    score: number
  }[] = []
  for (const [i, first] of pairSets.entries()) {
    for (const second of pairSets.slice(i + 1)) {
      const firstSlots = objectiveSlots.map(({ candidates }) =>
        candidates.some(({ setKey }) => setKey === first)
      )
      const secondSlots = objectiveSlots.map(({ candidates }) =>
        candidates.some(({ setKey }) => setKey === second)
      )
      const possible = firstSlots.some(
        (available, a) =>
          available &&
          firstSlots.some(
            (available, b) =>
              available &&
              a < b &&
              secondSlots.filter(
                (available, slot) => available && slot !== a && slot !== b
              ).length >= 2
          )
      )
      if (!possible) continue
      const inputs = { ...reference }
      for (const candidate of objectiveSets) {
        const key = artifactInputKey(objective.teamCharId, 'artSet', candidate)
        if (key in inputs)
          inputs[key] = candidate === first || candidate === second ? 2 : 0
      }
      pairPlans.push({
        sets: [first, second],
        score: evaluateDependencyGraph(graph, inputs)[0],
      })
    }
  }
  pairPlans.sort(
    (a, b) =>
      b.score - a.score ||
      a.sets[0].localeCompare(b.sets[0]) ||
      a.sets[1].localeCompare(b.sets[1])
  )
  if (
    options.objectiveSetPlan !== undefined &&
    options.objectivePairPlan !== undefined
  )
    throw new Error('Choose one objective set plan')
  if (options.objectiveSetPlan !== undefined) {
    if (
      !Number.isSafeInteger(options.objectiveSetPlan) ||
      options.objectiveSetPlan < 0 ||
      options.objectiveSetPlan >= plans.length
    )
      throw new Error('Invalid objective set plan')
    preferredFour.set(
      objective.teamCharId,
      plan && 'four' in plan ? plan.four : plans[options.objectiveSetPlan].set
    )
  }
  let preferredPair: [Candidate['setKey'], Candidate['setKey']] | undefined
  if (options.objectivePairPlan !== undefined) {
    if (
      !Number.isSafeInteger(options.objectivePairPlan) ||
      options.objectivePairPlan < 0 ||
      options.objectivePairPlan >= pairPlans.length
    )
      throw new Error('Invalid objective pair plan')
    if (preferredFour.has(objective.teamCharId))
      throw new Error('Objective requires a four-piece set')
    preferredPair =
      plan && 'pair' in plan
        ? plan.pair
        : pairPlans[options.objectivePairPlan].sets
  }

  function projectSets(inputs: Record<string, number>, fixed: number) {
    if (options.projection !== 'ranked' || context) return
    for (const [member, set] of preferredFour) {
      const positions = variables.flatMap((variable, i) =>
        variable.member === member ? [i] : []
      )
      if (positions.every((i) => i < fixed)) continue
      const key = artifactInputKey(member, 'artSet', set)
      if (key in inputs) inputs[key] = 4
    }
    if (
      preferredPair &&
      variables.some(
        (variable, i) => variable.member === objective.teamCharId && i >= fixed
      )
    )
      for (const set of preferredPair) {
        const key = artifactInputKey(objective.teamCharId, 'artSet', set)
        if (key in inputs) inputs[key] = 2
      }
  }

  function score(prefix: readonly Candidate[]) {
    const values = { ...reference }
    prefix.forEach((candidate, i) => {
      for (const [key, value] of Object.entries(averages[i]))
        values[key] -= value
      for (const [key, value] of Object.entries(candidate.values))
        values[key] += value
    })
    projectSets(values, prefix.length)
    const result = evaluateDependencyGraph(graph, values)
    const deficit = constraints.reduce(
      (sum, { minimum }, i) =>
        sum +
        Math.max(0, minimum - result[i + 1]) / Math.max(1, Math.abs(minimum)),
      0
    )
    return [-deficit, result[0]]
  }

  for (const [i, variable] of variables.entries()) {
    const ranked = variable.candidates.map((candidate) => {
      const inputs = { ...reference }
      for (const [key, value] of Object.entries(averages[i]))
        inputs[key] -= value
      for (const [key, value] of Object.entries(candidate.values))
        inputs[key] += value
      projectSets(inputs, 0)
      const result = evaluateDependencyGraph(graph, inputs)
      const deficit = constraints.reduce(
        (sum, { minimum }, k) =>
          sum +
          Math.max(0, minimum - result[k + 1]) / Math.max(1, Math.abs(minimum)),
        0
      )
      return { candidate, deficit, objective: result[0] }
    })
    ranked.sort(
      (a, b) =>
        a.deficit - b.deficit ||
        b.objective - a.objective ||
        a.candidate.id.localeCompare(b.candidate.id)
    )
    const selected = new Set<string>()
    const sets = new Set<string>()
    const limit = options.maxCandidatesPerSlot
    const preferred = preferredFour.get(variable.member)
    if (preferred)
      for (const { candidate } of ranked
        .filter(({ candidate }) => candidate.setKey === preferred)
        .slice(0, Math.min(24, limit))) {
        selected.add(candidate.id)
        sets.add(candidate.setKey)
      }
    if (preferredPair && variable.member === objective.teamCharId)
      for (const set of preferredPair)
        for (const { candidate } of ranked
          .filter(({ candidate }) => candidate.setKey === set)
          .slice(0, Math.min(12, Math.floor(limit / 2)))) {
          selected.add(candidate.id)
          sets.add(candidate.setKey)
        }
    for (const { candidate } of ranked.slice(0, Math.ceil(limit / 2))) {
      if (selected.size >= limit) break
      selected.add(candidate.id)
      sets.add(candidate.setKey)
    }
    for (const { candidate } of ranked) {
      if (selected.size >= limit) break
      if (sets.has(candidate.setKey)) continue
      selected.add(candidate.id)
      sets.add(candidate.setKey)
    }
    for (const { candidate } of ranked) {
      if (selected.size >= limit) break
      selected.add(candidate.id)
    }
    variable.candidates = ranked
      .filter(({ candidate }) => selected.has(candidate.id))
      .map(({ candidate }) => candidate)
    await new Promise<void>((resolve) => setTimeout(resolve, 0))
  }

  if (options.projection === 'ranked' && !context) {
    const average = (candidates: readonly Candidate[]) => {
      const values: Record<string, number> = {}
      for (const candidate of candidates)
        for (const [key, value] of Object.entries(candidate.values))
          values[key] = (values[key] ?? 0) + value / candidates.length
      return values
    }
    for (const [i, variable] of variables.entries()) {
      const best = variable.candidates.slice(0, 8)
      const preferred = preferredFour.get(variable.member)
      const setBest = preferred
        ? variable.candidates
            .filter(({ setKey }) => setKey === preferred)
            .slice(0, 8)
        : []
      const all = average(best)
      if (setBest.length) {
        const setAverage = average(setBest)
        for (const key of new Set([
          ...Object.keys(all),
          ...Object.keys(setAverage),
        ]))
          all[key] = (all[key] ?? 0) * 0.2 + (setAverage[key] ?? 0) * 0.8
      }
      averages[i] = all
    }
    for (const key of graph.dynamicKeys) reference[key] = 0
    for (const values of averages)
      for (const [key, value] of Object.entries(values)) reference[key] += value
  }

  function possible(prefix: readonly Candidate[]) {
    const i = prefix.length - 1
    const member = variables[i].member
    const indices = variables.flatMap((variable, index) =>
      variable.member === member ? [index] : []
    )
    const sets = indices.map((index) =>
      index < prefix.length
        ? new Set([prefix[index].setKey])
        : new Set(variables[index].candidates.map(({ setKey }) => setKey))
    )
    const preferred = preferredFour.get(member)
    if (preferred && sets.filter((domain) => domain.has(preferred)).length < 4)
      return false
    if (
      preferredPair &&
      member === objective.teamCharId &&
      preferredPair.some(
        (set) => sets.filter((domain) => domain.has(set)).length < 2
      )
    )
      return false
    return areArtifactSetDomainsPossible(sets, evaluator.setExclusions[member])
  }
  const proposals = await constructTeamBeam({
    variables,
    width: options.width,
    perParent: options.perParent,
    possible,
    score,
    onStep: options.onStep,
  })
  let best:
    | { assignment: SearchAssignment; evaluation: SearchEvaluation }
    | undefined
  for (const [index, proposal] of proposals.entries()) {
    const assignment: SearchAssignment = Object.create(null)
    proposal.forEach(({ id }, i) => {
      const { member, slot } = variables[i]
      ;(assignment[member] ??= [])[slot] = id
    })
    const evaluation = evaluator.evaluate(assignment)
    if (
      evaluation.feasible &&
      (!best || evaluation.objective > best.evaluation.objective)
    )
      best = { assignment, evaluation }
    options.onVerified?.(
      Object.fromEntries(
        Object.entries(assignment).map(([member, ids]) => [member, [...ids]])
      ),
      { ...evaluation, constraints: [...evaluation.constraints] }
    )
    if (index % 10 === 9)
      await new Promise<void>((resolve) => setTimeout(resolve, 0))
  }
  return { best, proposed: proposals.length, plans, pairPlans }
}
