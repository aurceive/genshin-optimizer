import { SandboxStorage } from '@genshin-optimizer/common/database'
import { allArtifactSlotKeys } from '@genshin-optimizer/gi/consts'
import { ArtCharDatabase } from '@genshin-optimizer/gi/db'
import {
  areArtifactSetDomainsPossible,
  exclusionToAllowed,
  supportedArtifactSetDomains,
} from '@genshin-optimizer/gi/solver'
import { createTeamCandidateEvaluator } from './teamCandidate'
import {
  artifactInputValues,
  evaluateDependencyGraph,
  extractTeamDependencyGraph,
  type TeamGraphTarget,
} from './teamDependencyGraph'
import {
  type RegionSearchOptions,
  type RegionVariable,
  searchTeamRegions,
} from './teamRegionSearch'
import {
  inferRequiredFourPieceSet,
  requiredFourPieceFrontier,
  supportedRequiredFourPieceDomains,
} from './teamTargetSetInference'

export async function* runConstructiveTeamSearch(
  database: ArtCharDatabase,
  teamId: string,
  objective: TeamGraphTarget,
  constraints: { target: TeamGraphTarget; minimum: number }[],
  options: Pick<
    RegionSearchOptions,
    | 'maxRegions'
    | 'progressEvery'
    | 'signal'
    | 'resume'
    | 'metrics'
    | 'onVerified'
  > & {
    algorithm?:
      | 'constructive-regions-v1'
      | 'constructive-regions-v2'
      | 'constructive-regions-v3'
      | 'constructive-regions-v4'
  }
) {
  const preparationStarted = options.metrics ? performance.now() : 0
  const algorithm = options.algorithm ?? 'constructive-regions-v2'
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
    if (options.metrics)
      options.metrics.preparationMs += performance.now() - preparationStarted
    yield* searchTeamRegions({
      ...options,
      variables,
      context: JSON.stringify({
        algorithm: 'empty-domain-v1',
        objective,
        constraints,
        exclusions: evaluator.setExclusions,
      }),
      setsPossible: () => true,
      verify: evaluator.evaluate,
      trackCartesian:
        algorithm === 'constructive-regions-v3' ||
        algorithm === 'constructive-regions-v4',
    })
    return
  }
  const graph = extractTeamDependencyGraph(snapshot, teamId, [
    objective,
    ...constraints.map(({ target }) => target),
  ])
  const graphKeys = new Set(graph.dynamicKeys)
  const requiredFour = evaluator.members.map(({ teamCharId }) =>
    algorithm === 'constructive-regions-v4'
      ? inferRequiredFourPieceSet(
          allArtifactSlotKeys.map(
            (slot) =>
              new Set(
                evaluator.domains[teamCharId][slot].map(({ setKey }) => setKey)
              )
          ),
          evaluator.setExclusions[teamCharId]
        )
      : undefined
  )
  const requiredByMember = new Map(
    evaluator.members.flatMap(({ teamCharId }, i) => {
      const required = requiredFour[i]
      return required ? [[teamCharId, required] as const] : []
    })
  )
  const variables: RegionVariable[] = []
  const contributions: Record<string, number>[][] = []
  const reference = Object.fromEntries(graph.dynamicKeys.map((key) => [key, 0]))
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
        return Object.fromEntries(
          Object.entries(artifactInputValues(teamCharId, [art])).filter(
            ([key, value]) => graphKeys.has(key) && value !== 0
          )
        )
      })
      if (values[0])
        for (const [key, value] of Object.entries(values[0]))
          reference[key] += value
      variables.push({
        member: teamCharId,
        slot: index,
        candidates: artifacts.map((art) => art.id),
        priority: constraints.some(
          ({ target }) => target.teamCharId === teamCharId
        )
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
    const baseline = contributions[i][0] ?? {}
    const ranked = variable.candidates.map((id, j) => {
      const inputs = { ...reference }
      for (const [key, value] of Object.entries(baseline)) inputs[key] -= value
      for (const [key, value] of Object.entries(contributions[i][j]))
        inputs[key] += value
      const result = evaluateDependencyGraph(graph, inputs)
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

  if (algorithm !== 'constructive-regions-v1') {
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
      variable.groups = orderedGroups.flatMap(([key, ids]) =>
        ids.map(() => key)
      )
    }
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
  function selectCandidate(domains: readonly (readonly string[])[], i: number) {
    const inputs = Object.fromEntries(graph.dynamicKeys.map((key) => [key, 0]))
    domains.forEach((domain, j) => {
      const values = contributionsById[j].get(domain[0])
      if (!values) throw new Error('Missing candidate contribution')
      for (const [key, value] of Object.entries(values)) inputs[key] += value
    })
    const original = contributionsById[i].get(domains[i][0])
    if (!original) throw new Error('Missing candidate contribution')
    let best: { id: string; deficit: number; objective: number } | undefined
    for (const id of domains[i]) {
      const values = contributionsById[i].get(id)
      if (!values) throw new Error('Missing candidate contribution')
      const adjusted = { ...inputs }
      for (const [key, value] of Object.entries(original))
        adjusted[key] -= value
      for (const [key, value] of Object.entries(values)) adjusted[key] += value
      const result = evaluateDependencyGraph(graph, adjusted)
      const deficit = constraints.reduce(
        (sum, { minimum }, k) =>
          sum +
          Math.max(0, minimum - result[k + 1]) / Math.max(1, Math.abs(minimum)),
        0
      )
      if (
        !best ||
        deficit < best.deficit ||
        (deficit === best.deficit && result[0] > best.objective)
      )
        best = { id, deficit, objective: result[0] }
    }
    if (!best) throw new Error('Cannot select from an empty domain')
    return best.id
  }
  function setsPossible(domains: readonly (readonly string[])[]): boolean {
    return evaluator.members.every(({ teamCharId }, memberIndex) => {
      const sets = allArtifactSlotKeys.map((_, slot) => {
        const domain = domains[memberIndex * allArtifactSlotKeys.length + slot]
        return new Set(domain.map(setFor))
      })
      const exclusion = evaluator.setExclusions[teamCharId]
      return areArtifactSetDomainsPossible(sets, exclusion)
    })
  }
  const setCaches = evaluator.members.map(
    () => new Map<string, ReturnType<typeof supportedArtifactSetDomains>>()
  )
  function propagateSets(domains: readonly (readonly string[])[]) {
    const result = [...domains]
    for (const [memberIndex, { teamCharId }] of evaluator.members.entries()) {
      const exclusion = evaluator.setExclusions[teamCharId]
      if (!exclusion || !Object.keys(exclusion).length) continue
      const offset = memberIndex * allArtifactSlotKeys.length
      let sets = allArtifactSlotKeys.map(
        (_, slot) => new Set(domains[offset + slot].map(setFor))
      )
      const required = requiredFour[memberIndex]
      if (required) {
        const supported = supportedRequiredFourPieceDomains(sets, required)
        if (!supported) return undefined
        sets = supported
      }
      const key = JSON.stringify(sets.map((domain) => [...domain].sort()))
      const cache = setCaches[memberIndex]
      if (!cache.has(key)) {
        if (cache.size >= 2048) cache.clear()
        cache.set(key, supportedArtifactSetDomains(sets, exclusion))
      }
      const supported = cache.get(key)
      if (!supported) return undefined
      for (let slot = 0; slot < allArtifactSlotKeys.length; slot++)
        result[offset + slot] = domains[offset + slot].filter((id) =>
          supported[slot].has(setFor(id))
        )
    }
    return result
  }
  if (!globalThis.crypto?.subtle)
    throw new Error('Web Crypto is required to identify the search input')
  const identity = JSON.stringify({
    algorithm,
    graph,
    constraints,
    exclusions: evaluator.setExclusions,
    contributions,
    weaponIds: snapshot.teams
      .get(teamId)!
      .loadoutData.map((loadout) =>
        loadout ? snapshot.teams.getLoadoutWeaponId(loadout) : undefined
      ),
  })
  const hash = await globalThis.crypto.subtle.digest(
    'SHA-256',
    new TextEncoder().encode(identity)
  )
  const context = Array.from(new Uint8Array(hash))
    .map((byte) => byte.toString(16).padStart(2, '0'))
    .join('')
  if (options.metrics)
    options.metrics.preparationMs += performance.now() - preparationStarted
  yield* searchTeamRegions({
    ...options,
    variables,
    context,
    setsPossible,
    ...(algorithm !== 'constructive-regions-v1'
      ? { propagateAllDifferent: true, propagateSets }
      : {}),
    ...(algorithm === 'constructive-regions-v3' ||
    algorithm === 'constructive-regions-v4'
      ? {
          adaptiveVariableOrdering: true,
          selectCandidate,
          trackCartesian: true,
        }
      : {}),
    ...(algorithm === 'constructive-regions-v4'
      ? {
          initialFrontier: requiredFourPieceFrontier(
            variables,
            requiredByMember
          ),
        }
      : {}),
    verify: evaluator.evaluate,
  })
}
