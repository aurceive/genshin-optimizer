import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { SandboxStorage } from '@genshin-optimizer/common/database'
import { allArtifactSlotKeys } from '@genshin-optimizer/gi/consts'
import { ArtCharDatabase } from '@genshin-optimizer/gi/db'
import {
  areArtifactSetDomainsPossible,
  isArtifactSetCombinationAllowed,
} from '@genshin-optimizer/gi/solver'
import { createTeamCandidateEvaluator } from './teamCandidate'
import {
  artifactInputValues,
  extractTeamDependencyGraph,
} from './teamDependencyGraph'
import { createLocalConstraintProbe } from './teamGraphAnalysis'
import { enumerateLocalTeams } from './teamLocalConstruction'

describe.skipIf(!process.env['GO_TEAM_BASELINE_EXPORT'])(
  'private local construction',
  () => {
    it('examines a bounded local join without seeding from equipped artifacts', () => {
      const input = readFileSync(process.env['GO_TEAM_BASELINE_EXPORT']!)
      expect(createHash('sha256').update(input).digest('hex')).toBe(
        '6e6cc92315c3b2b7e58b75fe7d21aae27febc594ae8ba779d9d426472be48e15'
      )
      const db = new ArtCharDatabase(1, new SandboxStorage({}))
      const imported = db.importGOOD(
        JSON.parse(input.toString('utf8')),
        false,
        false,
        true
      )
      expect(imported.artifacts.invalid).toHaveLength(0)
      const team = db.teams.get('team_77')
      if (!team) throw new Error('Missing team_77')
      const member = (key: string) => {
        const loadout = team.loadoutData.find(
          (entry) => entry && db.teamChars.get(entry.teamCharId)?.key === key
        )
        if (!loadout) throw new Error(`Missing ${key}`)
        return loadout.teamCharId
      }
      const objective = { teamCharId: member('Mitya'), customTarget: 'DMG*ERM' }
      const target = { teamCharId: member('Valeriy'), customTarget: 'Fav prob' }
      const verifier = createTeamCandidateEvaluator(db, 'team_77', objective, [
        { target, minimum: 0.9397 },
      ])
      const graph = extractTeamDependencyGraph(db, 'team_77', [target], {
        allowUnresolvedReads: true,
      })
      const localFav = createLocalConstraintProbe(graph, 0, target.teamCharId)
      const setFor = (id: string) => {
        const artifact = db.arts.get(id)
        if (!artifact) throw new Error(`Unknown artifact ${id}`)
        return artifact.setKey
      }
      const maxVisits = 5000
      let visits = 0
      class LocalBudgetExceeded extends Error {}
      const members = verifier.members.map(({ teamCharId }) => ({
        member: teamCharId,
        domains: allArtifactSlotKeys.map((slot) =>
          verifier.domains[teamCharId][slot].map(({ id }) => id).sort()
        ),
        possible: (
          ids: readonly string[],
          remaining: readonly (readonly string[])[]
        ) => {
          if (visits === maxVisits) throw new LocalBudgetExceeded()
          visits++
          return areArtifactSetDomainsPossible(
            [
              ...ids.map((id) => new Set([setFor(id)])),
              ...remaining.map((domain) => new Set(domain.map(setFor))),
            ],
            verifier.setExclusions[teamCharId]
          )
        },
        allowed: (ids: readonly string[]) =>
          isArtifactSetCombinationAllowed(
            ids.map(setFor),
            verifier.setExclusions[teamCharId]
          ),
      }))
      let checked = 0
      let feasible = 0
      let best: number | undefined
      let budgetExceeded = false
      try {
        for (const assignment of enumerateLocalTeams(members)) {
          expect(verifier.check(assignment)).toEqual([])
          const evaluation = verifier.evaluate(assignment)
          const artifacts = assignment[target.teamCharId].map((id) => {
            const art = db.arts.get(id)
            if (!art) throw new Error(`Unknown artifact ${id}`)
            return art
          })
          expect(
            localFav(artifactInputValues(target.teamCharId, artifacts))
          ).toBeCloseTo(evaluation.constraints[0], 12)
          if (evaluation.feasible) {
            feasible++
            best = Math.max(
              best ?? Number.NEGATIVE_INFINITY,
              evaluation.objective
            )
          }
          if (++checked === 20) break
        }
      } catch (error) {
        if (!(error instanceof LocalBudgetExceeded)) throw error
        budgetExceeded = true
      }
      expect(budgetExceeded ? visits === maxVisits : checked === 20).toBe(true)
      console.log(
        'local team construction:',
        JSON.stringify({ visits, checked, feasible, best, budgetExceeded })
      )
    }, 300000)
  }
)
