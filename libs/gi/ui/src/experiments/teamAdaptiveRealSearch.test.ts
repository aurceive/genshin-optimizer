import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { SandboxStorage } from '@genshin-optimizer/common/database'
import { ArtCharDatabase } from '@genshin-optimizer/gi/db'
import { createTeamCandidateEvaluator } from './teamCandidate'
import { runPersistedConstructiveTeamSearch } from './teamConstructivePersisted'
import type { RegionSearchEvent } from './teamRegionSearch'

describe.skipIf(!process.env['GO_TEAM_BASELINE_EXPORT'])(
  'private adaptive search comparison',
  () => {
    it('compares independently verified quality curves without using equipped builds', async () => {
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
      const constraints = [
        {
          target: { teamCharId: member('Valeriy'), customTarget: 'Fav prob' },
          minimum: 0.9397,
        },
      ]
      const verifier = createTeamCandidateEvaluator(
        db,
        'team_77',
        objective,
        constraints
      )
      const results = []
      for (const algorithm of [
        'constructive-regions-v2',
        'constructive-regions-v3',
        'constructive-regions-v4',
      ] as const) {
        const started = performance.now()
        const curve: {
          verified: number
          elapsedMs: number
          objective: number
        }[] = []
        const distinct = new Set<string>()
        let previous: string[] | undefined
        let changedSlots = 0
        let transitions = 0
        let finished: (RegionSearchEvent & { runId: string }) | undefined
        for await (const event of runPersistedConstructiveTeamSearch(
          db,
          'team_77',
          objective,
          constraints,
          {
            algorithm,
            maxRegions: Number(process.env['GO_TEAM_REGION_BUDGET'] ?? 2000),
            progressEvery: 100,
            onVerified: (assignment) => {
              const ids = Object.values(assignment).flat()
              distinct.add(JSON.stringify(ids))
              if (previous) {
                changedSlots += ids.filter(
                  (id, i) => id !== previous![i]
                ).length
                transitions++
              }
              previous = ids
            },
          }
        )) {
          if (event.kind === 'incumbent') {
            const best = event.state.best!
            expect(verifier.check(best.assignment)).toEqual([])
            expect(verifier.evaluate(best.assignment)).toEqual(best.evaluation)
            curve.push({
              verified: event.state.counts.verified,
              elapsedMs: performance.now() - started,
              objective: best.evaluation.objective,
            })
          }
          if (event.kind === 'finished') finished = event
        }
        if (!finished?.state.best)
          throw new Error(`No solution from ${algorithm}`)
        const elapsedMs = performance.now() - started
        if (
          algorithm === 'constructive-regions-v3' ||
          algorithm === 'constructive-regions-v4'
        ) {
          expect(db.teamOptimizerCheckpoints.get(finished.runId)).toMatchObject(
            {
              version: algorithm === 'constructive-regions-v3' ? 4 : 5,
              algorithm,
            }
          )
          let resumed: RegionSearchEvent | undefined
          for await (const event of runPersistedConstructiveTeamSearch(
            db,
            'team_77',
            objective,
            constraints,
            { resumeId: finished.runId, maxRegions: 1, progressEvery: 1 }
          ))
            resumed = event
          expect(resumed?.state.counts.regions).toBe(
            finished.state.counts.regions + 1
          )
          expect(resumed?.state.accounting).toBeDefined()
        }
        results.push({
          algorithm,
          elapsedMs,
          verified: finished.state.counts.verified,
          best: finished.state.best.evaluation.objective,
          distinct: distinct.size,
          averageChangedSlots: transitions
            ? changedSlots / transitions
            : undefined,
          curve,
        })
      }
      console.log('team search quality comparison:', JSON.stringify(results))
    }, 600000)
  }
)
