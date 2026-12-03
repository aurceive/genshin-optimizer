import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { SandboxStorage } from '@genshin-optimizer/common/database'
import { ArtCharDatabase } from '@genshin-optimizer/gi/db'
import type { SearchEvent } from './teamNeighborhoodSearch'
import { runPersistedTeamOptimizerExperiment } from './teamOptimizerPersisted'

describe.skipIf(!process.env['GO_TEAM_BASELINE_EXPORT'])(
  'private team search',
  () => {
    it('searches and independently verifies real neighborhood candidates', async () => {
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
      expect(
        imported.characters.invalid.length +
          imported.weapons.invalid.length +
          imported.artifacts.invalid.length
      ).toBe(0)
      const team = db.teams.get('team_77')
      if (!team) throw new Error('Missing team_77')
      function memberId(key: string) {
        const loadout = team!.loadoutData.find(
          (item) => item && db.teamChars.get(item.teamCharId)?.key === key
        )
        if (!loadout) throw new Error(`Missing ${key}`)
        return loadout.teamCharId
      }
      const objective = {
        teamCharId: memberId('Mitya'),
        customTarget: 'DMG*ERM',
      }
      const constraint = {
        teamCharId: memberId('Valeriy'),
        customTarget: 'Fav prob',
      }
      const started = performance.now()
      let firstImprovementMs: number | undefined
      let initialScore: number | undefined
      let lastScore: number | undefined
      let finished: SearchEvent | undefined
      let runId: string | undefined
      const maxCandidates = Number(
        process.env['GO_TEAM_SEARCH_BUDGET'] ?? 25000
      )
      for await (const event of runPersistedTeamOptimizerExperiment(
        db,
        'team_77',
        objective,
        [{ target: constraint, minimum: 0.9397 }],
        { maxCandidates, progressEvery: 1000, includePairs: true }
      )) {
        runId = event.runId
        if (event.kind === 'incumbent') {
          if (initialScore === undefined)
            initialScore = event.evaluation.objective
          else if (firstImprovementMs === undefined)
            firstImprovementMs = performance.now() - started
          expect(event.evaluation.feasible).toBe(true)
          expect(event.evaluation.objective).toBeGreaterThanOrEqual(
            lastScore ?? event.evaluation.objective
          )
          lastScore = event.evaluation.objective
        }
        if (event.kind === 'finished') finished = event
      }
      expect(initialScore).toBeCloseTo(8267474.407699972, 4)
      expect(finished).toBeDefined()
      if (!runId || !finished) throw new Error('Search did not finish')
      const restored = new ArtCharDatabase(
        1,
        new SandboxStorage(Object.fromEntries(db.storage.entries))
      )
      const checkpoint = restored.teamOptimizerCheckpoints.get(runId)
      if (!checkpoint) throw new Error('Checkpoint was not persisted')
      if (checkpoint.version !== 1)
        throw new Error('Unexpected checkpoint version')
      expect(checkpoint.objective).toBe(lastScore)
      expect(checkpoint.status).toBe(finished.reason)
      const resumed = runPersistedTeamOptimizerExperiment(
        restored,
        'team_77',
        objective,
        [{ target: constraint, minimum: 0.9397 }],
        {
          maxCandidates: 1,
          progressEvery: 1,
          initial: checkpoint.bestAssignment,
          expectedFingerprint: checkpoint.inputFingerprint,
        }
      )
      const resumedInitial = await resumed.next()
      expect(resumedInitial.value?.evaluation.objective).toBe(lastScore)
      await resumed.return(undefined)
      expect(
        restored.teamOptimizerCheckpoints.get(resumedInitial.value!.runId)
          ?.status
      ).toBe('cancelled')
      restored.teams.set('team_77', { name: 'changed snapshot' })
      const mismatched = runPersistedTeamOptimizerExperiment(
        restored,
        'team_77',
        objective,
        [{ target: constraint, minimum: 0.9397 }],
        {
          maxCandidates: 1,
          progressEvery: 1,
          initial: checkpoint.bestAssignment,
          expectedFingerprint: checkpoint.inputFingerprint,
        }
      )
      await expect(mismatched.next()).rejects.toThrow(
        'Saved search does not match the current team snapshot'
      )
      console.log(
        'team search:',
        JSON.stringify({
          initialScore,
          lastScore,
          firstImprovementMs,
          durationMs: performance.now() - started,
          counts: finished?.counts,
          reason: finished?.reason,
        })
      )
    }, 300000)
  }
)
