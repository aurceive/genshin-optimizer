import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { SandboxStorage } from '@genshin-optimizer/common/database'
import { allArtifactSlotKeys } from '@genshin-optimizer/gi/consts'
import { ArtCharDatabase } from '@genshin-optimizer/gi/db'
import { createTeamCandidateEvaluator } from './teamCandidate'
import { runPersistedConstructiveTeamSearch } from './teamConstructivePersisted'
import { runConstructiveTeamSearch } from './teamConstructiveSearch'
import {
  createRegionSearchMetrics,
  type RegionSearchEvent,
} from './teamRegionSearch'
import { restoreSearchSpace } from './teamSearchSpace'

describe.skipIf(!process.env['GO_TEAM_BASELINE_EXPORT'])(
  'private constructive team search',
  () => {
    it('constructs and independently verifies solutions without a baseline', async () => {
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
      const memberId = (key: string) => {
        const member = team.loadoutData.find(
          (item) => item && db.teamChars.get(item.teamCharId)?.key === key
        )
        if (!member) throw new Error(`Missing ${key}`)
        return member.teamCharId
      }
      const objective = {
        teamCharId: memberId('Mitya'),
        customTarget: 'DMG*ERM',
      }
      const constraints = [
        {
          target: { teamCharId: memberId('Valeriy'), customTarget: 'Fav prob' },
          minimum: 0.9397,
        },
      ]
      const verifier = createTeamCandidateEvaluator(
        db,
        'team_77',
        objective,
        constraints
      )
      let legacy: RegionSearchEvent | undefined
      for await (const event of runConstructiveTeamSearch(
        db,
        'team_77',
        objective,
        constraints,
        {
          algorithm: 'constructive-regions-v1',
          maxRegions: 2,
          progressEvery: 2,
        }
      ))
        legacy = event
      if (!legacy) throw new Error('Legacy search did not save its frontier')
      const legacyId = db.teamOptimizerCheckpoints.new({
        version: 2,
        algorithm: 'constructive-regions-v1',
        teamId: 'team_77',
        config: { objective, constraints },
        state: legacy.state,
        status: 'budget',
        elapsedMs: 0,
        timestamp: Date.now(),
      })
      if (!legacyId) throw new Error('Could not save legacy search')
      let expectedLegacy: RegionSearchEvent | undefined
      for await (const event of runConstructiveTeamSearch(
        db,
        'team_77',
        objective,
        constraints,
        {
          algorithm: 'constructive-regions-v1',
          resume: legacy.state,
          maxRegions: 1,
          progressEvery: 1,
        }
      ))
        expectedLegacy = event
      let resumedLegacy: RegionSearchEvent | undefined
      for await (const event of runPersistedConstructiveTeamSearch(
        db,
        'team_77',
        objective,
        constraints,
        { resumeId: legacyId, maxRegions: 1, progressEvery: 1 }
      ))
        resumedLegacy = event
      expect(resumedLegacy?.state).toEqual(expectedLegacy?.state)
      expect(db.teamOptimizerCheckpoints.get(legacyId)).toMatchObject({
        version: 2,
        algorithm: 'constructive-regions-v1',
      })
      let firstRun: (RegionSearchEvent & { runId: string }) | undefined
      for await (const event of runPersistedConstructiveTeamSearch(
        db,
        'team_77',
        objective,
        constraints,
        { maxRegions: 1, progressEvery: 1 }
      ))
        firstRun = event
      expect(firstRun?.state.best).toBeUndefined()
      expect(firstRun?.reason).toBe('budget')
      if (!firstRun) throw new Error('Search did not save its frontier')
      const restoredSpace = restoreSearchSpace(firstRun.state.domains)
      const firstAddress = { model: restoredSpace.identity, index: '0' }
      expect(
        restoredSpace.addressOf(restoredSpace.pointAt(firstAddress))
      ).toEqual(firstAddress)
      expect(db.teamOptimizerCheckpoints.get(firstRun.runId)).toMatchObject({
        version: 3,
        algorithm: 'constructive-regions-v2',
      })
      const restored = new ArtCharDatabase(
        1,
        new SandboxStorage(Object.fromEntries(db.storage.entries))
      )
      let nextRun: (RegionSearchEvent & { runId: string }) | undefined
      for await (const event of runPersistedConstructiveTeamSearch(
        restored,
        'team_77',
        objective,
        constraints,
        { maxRegions: 1, progressEvery: 1, resumeId: firstRun.runId }
      ))
        nextRun = event
      expect(nextRun?.runId).toBe(firstRun.runId)
      expect(nextRun?.state.counts.regions).toBe(2)
      expect(nextRun?.state.best).toBeUndefined()
      const configId = restored.teamChars.get(memberId('Valeriy'))!.optConfigId
      const oldExclusion = structuredClone(
        restored.optConfigs.get(configId)!.artSetExclusion
      )
      restored.optConfigs.set(configId, {
        artSetExclusion: { WanderersTroupe: [2, 4] },
      })
      const changed = runPersistedConstructiveTeamSearch(
        restored,
        'team_77',
        objective,
        constraints,
        { maxRegions: 1, progressEvery: 1, resumeId: firstRun.runId }
      )
      await expect(changed.next()).rejects.toThrow('Search domains changed')
      expect(
        restored.teamOptimizerCheckpoints.get(firstRun.runId)?.status
      ).toBe('failed')
      restored.optConfigs.set(configId, { artSetExclusion: oldExclusion })
      for await (const event of runPersistedConstructiveTeamSearch(
        restored,
        'team_77',
        objective,
        constraints,
        { maxRegions: 1, progressEvery: 1, resumeId: firstRun.runId }
      ))
        nextRun = event
      expect(nextRun?.state.counts.regions).toBe(3)
      expect(
        restored.teamOptimizerCheckpoints.get(firstRun.runId)?.status
      ).toBe('budget')
      const started = performance.now()
      const metrics = createRegionSearchMetrics()
      let firstMs: number | undefined
      let finished: (RegionSearchEvent & { runId: string }) | undefined
      for await (const event of runPersistedConstructiveTeamSearch(
        db,
        'team_77',
        objective,
        constraints,
        {
          maxRegions: Number(process.env['GO_TEAM_REGION_BUDGET'] ?? 2000),
          progressEvery: 100,
          metrics,
        }
      )) {
        if (process.env['GO_TEAM_TRACE_PROGRESS'] && event.kind === 'progress')
          console.log(
            'constructive progress:',
            JSON.stringify({
              elapsedMs: performance.now() - started,
              counts: event.state.counts,
            })
          )
        if (event.kind === 'incumbent') {
          firstMs ??= performance.now() - started
          const best = event.state.best!
          expect(verifier.check(best.assignment)).toEqual([])
          expect(verifier.evaluate(best.assignment)).toEqual(best.evaluation)
          expect(best.evaluation.feasible).toBe(true)
        }
        if (event.kind === 'finished') finished = event
      }
      expect(finished).toBeDefined()
      if (!finished?.state.best) throw new Error('No feasible solution found')
      const durationMs = performance.now() - started
      const savedState = finished.state
      const restoredBest = new ArtCharDatabase(
        1,
        new SandboxStorage(Object.fromEntries(db.storage.entries))
      )
      const restoredTeam = restoredBest.teams.get('team_77')!
      const selected = verifier.initial
      const a = memberId('Mitya')
      const b = memberId('Odette')
      ;[selected[a][0], selected[b][0]] = [selected[b][0], selected[a][0]]
      for (const id of [a, b]) {
        const loadout = restoredTeam.loadoutData.find(
          (item) => item?.teamCharId === id
        )!
        const characterKey = restoredBest.teamChars.get(id)!.key
        const buildId = restoredBest.builds.new({
          characterKey,
          weaponId: restoredBest.teams.getLoadoutWeaponId(loadout),
          artifactIds: Object.fromEntries(
            allArtifactSlotKeys.map((slot, index) => [
              slot,
              selected[id][index],
            ])
          ) as Record<(typeof allArtifactSlotKeys)[number], string>,
        })
        restoredBest.teams.setLoadoutDatum('team_77', id, {
          buildType: 'real',
          buildId,
        })
      }
      const equippedFlower =
        restoredBest.chars.get('Mitya')?.equippedArtifacts.flower
      if (!equippedFlower) throw new Error('Missing equipped test artifact')
      restoredBest.arts.set(equippedFlower, { location: 'Odette' })
      const resumed = runPersistedConstructiveTeamSearch(
        restoredBest,
        'team_77',
        objective,
        constraints,
        {
          maxRegions: 1,
          progressEvery: 1,
          resumeId: finished.runId,
        }
      )
      const resumedEvent = await resumed.next()
      expect(resumedEvent.value?.state.domains).toBe(savedState.domains)
      await resumed.return(undefined)
      console.log(
        'constructive team search:',
        JSON.stringify({
          firstMs,
          durationMs,
          best: finished?.state.best?.evaluation.objective,
          baseline: 8267474.407699972,
          counts: finished?.state.counts,
          metrics,
          checkpointStateBytes: new TextEncoder().encode(
            JSON.stringify(finished.state)
          ).length,
          reason: finished?.reason,
        })
      )
    }, 300000)
  }
)
