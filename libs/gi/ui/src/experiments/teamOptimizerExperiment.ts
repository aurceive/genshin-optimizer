import { SandboxStorage } from '@genshin-optimizer/common/database'
import { allArtifactSlotKeys } from '@genshin-optimizer/gi/consts'
import { ArtCharDatabase } from '@genshin-optimizer/gi/db'
import { createTeamCandidateEvaluator } from './teamCandidate'
import type { TeamGraphTarget } from './teamDependencyGraph'
import {
  artifactInputValues,
  evaluateDependencyGraph,
  extractTeamDependencyGraph,
} from './teamDependencyGraph'
import type { SearchAssignment, SearchEvent } from './teamNeighborhoodSearch'
import { searchTeamNeighborhood } from './teamNeighborhoodSearch'

export type TeamOptimizerEvent = SearchEvent & { inputFingerprint: string }

export async function* runTeamOptimizerExperiment(
  database: ArtCharDatabase,
  teamId: string,
  objective: TeamGraphTarget,
  constraints: { target: TeamGraphTarget; minimum: number }[],
  options: {
    maxCandidates: number
    progressEvery: number
    includePairs?: boolean
    signal?: AbortSignal
    initial?: SearchAssignment
    expectedFingerprint?: string
  }
): AsyncGenerator<TeamOptimizerEvent> {
  const good = database.exportGOOD()
  delete good.teamOptimizerCheckpoints
  const asRecord = (value: unknown, name: string): Record<string, unknown> => {
    if (!value || typeof value !== 'object' || Array.isArray(value))
      throw new Error(`Invalid exported ${name}`)
    return value as Record<string, unknown>
  }
  if (!Array.isArray(good['teams'])) throw new Error('Invalid exported teams')
  const fingerprintInput = JSON.stringify({
    database: {
      ...good,
      dbMeta: { ...asRecord(good['dbMeta'], 'dbMeta'), lastEdit: 0 },
      teams: good['teams'].map((team) => ({
        ...asRecord(team, 'team'),
        lastEdit: 0,
      })),
    },
    teamId,
    objective,
    constraints,
  })
  const snapshot = new ArtCharDatabase(database.dbIndex, new SandboxStorage({}))
  const imported = snapshot.importGOOD(good, false, false, true)
  if (
    imported.characters.invalid.length ||
    imported.weapons.invalid.length ||
    imported.artifacts.invalid.length
  )
    throw new Error('Failed to construct a valid team search snapshot')
  if (!globalThis.crypto?.subtle)
    throw new Error('Web Crypto is required to fingerprint the search input')
  const digest = await globalThis.crypto.subtle.digest(
    'SHA-256',
    new TextEncoder().encode(fingerprintInput)
  )
  const inputFingerprint = Array.from(new Uint8Array(digest))
    .map((byte) => byte.toString(16).padStart(2, '0'))
    .join('')
  if (
    options.expectedFingerprint &&
    options.expectedFingerprint !== inputFingerprint
  )
    throw new Error('Saved search does not match the current team snapshot')
  const evaluator = createTeamCandidateEvaluator(
    snapshot,
    teamId,
    objective,
    constraints
  )
  const graph = extractTeamDependencyGraph(snapshot, teamId, [
    objective,
    ...constraints.map(({ target }) => target),
  ])
  const graphKeys = new Set(graph.dynamicKeys)
  const zeros = Object.fromEntries(graph.dynamicKeys.map((key) => [key, 0]))
  const contributions = new Map<string, Map<string, [string, number][]>>()
  const estimates = new WeakMap<SearchAssignment, number[]>()
  const domains = Object.fromEntries(
    evaluator.members.map(({ teamCharId }) => {
      const byId = new Map<string, [string, number][]>()
      const bySlot = allArtifactSlotKeys.map((slot) =>
        evaluator.domains[teamCharId][slot].map((art) => {
          const values = Object.entries(
            artifactInputValues(teamCharId, [art])
          ).filter(([key, value]) => graphKeys.has(key) && value !== 0)
          byId.set(art.id, values)
          return art.id
        })
      )
      contributions.set(teamCharId, byId)
      return [teamCharId, bySlot]
    })
  )
  for await (const event of searchTeamNeighborhood({
    ...options,
    initial: options.initial ?? evaluator.initial,
    domains,
    check: evaluator.check,
    verify: evaluator.evaluate,
    repairMembers: [
      ...new Set(constraints.map(({ target }) => target.teamCharId)),
    ],
    estimate: (assignment) => {
      const values = { ...zeros }
      for (const [member, ids] of Object.entries(assignment)) {
        const byId = contributions.get(member)
        if (!byId) throw new Error(`Unknown member ${member}`)
        for (const id of ids) {
          const contribution = byId.get(id)
          if (!contribution) throw new Error(`Unknown artifact ${id}`)
          for (const [key, value] of contribution) values[key] += value
        }
      }
      const result = evaluateDependencyGraph(graph, values)
      estimates.set(assignment, result)
      return result[0]
    },
    isPromisingRepair: (assignment) => {
      const result = estimates.get(assignment)
      if (!result) throw new Error('Missing repair estimate')
      return constraints.every(({ minimum }, i) => result[i + 1] >= minimum)
    },
  }))
    yield { ...event, inputFingerprint }
}
