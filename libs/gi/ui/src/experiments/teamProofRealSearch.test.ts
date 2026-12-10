import { createHash, randomUUID } from 'node:crypto'
import {
  existsSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import { SandboxStorage } from '@genshin-optimizer/common/database'
import { allArtifactSlotKeys } from '@genshin-optimizer/gi/consts'
import { ArtCharDatabase } from '@genshin-optimizer/gi/db'
import { createTeamCandidateEvaluator } from './teamCandidate'
import { runPersistedConstructiveTeamSearch } from './teamConstructivePersisted'
import type { RegionSearchEvent } from './teamRegionSearch'
import { countStructuralRegionPoints } from './teamStructuralCount'
import { inferRequiredFourPieceSet } from './teamTargetSetInference'

describe.skipIf(!process.env['GO_TEAM_BASELINE_EXPORT'])(
  'private covering search',
  () => {
    it('checks the set partition and persists a resumable target search', async () => {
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
      if (!team) throw new Error('Missing target team')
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
      const checkpointPath = process.env['GO_TEAM_PROOF_CHECKPOINT']
      let runId: string
      if (checkpointPath && existsSync(checkpointPath)) {
        const { id: _id, ...saved } = JSON.parse(
          readFileSync(checkpointPath, 'utf8')
        )
        const restoredId = db.teamOptimizerCheckpoints.new(saved)
        if (!restoredId)
          throw new Error('Invalid saved proof-search checkpoint')
        runId = restoredId
      } else {
        const controller = new AbortController()
        controller.abort()
        let initial: (RegionSearchEvent & { runId: string }) | undefined
        for await (const event of runPersistedConstructiveTeamSearch(
          db,
          'team_77',
          objective,
          constraints,
          {
            signal: controller.signal,
            maxRegions: 1,
            progressEvery: 1,
          }
        ))
          initial = event
        if (!initial) throw new Error('Missing initial frontier')
        expect(initial.reason).toBe('cancelled')
        expect(initial.state.frontier).toHaveLength(36)
        let expected = BigInt(1)
        for (const { teamCharId, characterKey } of verifier.members) {
          const slots = allArtifactSlotKeys.map(
            (slot) => verifier.domains[teamCharId][slot]
          )
          const required = inferRequiredFourPieceSet(
            slots.map((items) => new Set(items.map(({ setKey }) => setKey))),
            verifier.setExclusions[teamCharId]
          )
          if (characterKey === 'Odette')
            expect(required).toBe('HeartOfTheFurnace')
          if (characterKey === 'Sucrose')
            expect(required).toBe('ViridescentVenerer')
          if (!required) {
            expected *= slots.reduce(
              (product, items) => product * BigInt(items.length),
              BigInt(1)
            )
            continue
          }
          const main = slots.map(
            (items) => items.filter(({ setKey }) => setKey === required).length
          )
          let memberVolume = main.reduce(
            (product, count) => product * BigInt(count),
            BigInt(1)
          )
          for (let off = 0; off < 5; off++)
            memberVolume += main.reduce(
              (product, count, slot) =>
                product *
                BigInt(slot === off ? slots[slot].length - count : count),
              BigInt(1)
            )
          expected *= memberVolume
        }
        // dominance may exclude further points beyond the set partition
        expect(BigInt(initial.state.accounting!.remaining) <= expected).toBe(
          true
        )
        const kept = initial.state.frontier[0].map((_, i) =>
          Math.max(...initial!.state.frontier.map((region) => region[i][1]))
        )
        console.log(
          'kept candidates per slot:',
          JSON.stringify(kept),
          'set partition volume:',
          expected.toString()
        )
        expect(initial.state.accounting?.checked).toBe('0')
        const model = JSON.parse(initial.state.domains)
        const uniquePoints = countStructuralRegionPoints(
          model.variables,
          initial.state.frontier
        )
        expect(uniquePoints).toBeGreaterThan(BigInt(0))
        expect(uniquePoints).toBeLessThan(expected)
        runId = initial.runId
        console.log(
          'initial set partition:',
          JSON.stringify({
            ...initial.state.accounting,
            uniqueIdSetCompatible: uniquePoints.toString(),
          })
        )
      }
      const previous = db.teamOptimizerCheckpoints.get(runId)
      if (previous?.version !== 6)
        throw new Error('Missing proof-search checkpoint')
      const previousRegions = previous.state.counts.regions
      const searchStarted = performance.now()
      for await (const event of runPersistedConstructiveTeamSearch(
        db,
        'team_77',
        objective,
        constraints,
        {
          resumeId: runId,
          maxRegions: Number(process.env['GO_TEAM_REGION_BUDGET'] ?? 2000),
          progressEvery: 100,
          onVerified: (assignment, evaluation) => {
            expect(verifier.check(assignment)).toEqual([])
            expect(verifier.evaluate(assignment)).toEqual(evaluation)
          },
        }
      )) {
        if (checkpointPath) {
          const saved = db.teamOptimizerCheckpoints.get(event.runId)
          if (!saved) throw new Error('Missing updated checkpoint')
          const checkpoint = Object.fromEntries(
            Object.entries(saved).filter(([key]) => key !== 'id')
          )
          const temporary = `${checkpointPath}.${randomUUID()}.tmp`
          writeFileSync(temporary, JSON.stringify(checkpoint), { flag: 'wx' })
          try {
            renameSync(temporary, checkpointPath)
          } finally {
            if (existsSync(temporary)) unlinkSync(temporary)
          }
        }
        if (event.kind === 'incumbent')
          console.log(
            'incumbent:',
            JSON.stringify({
              seconds: Math.round(performance.now() - searchStarted) / 1000,
              regions: event.state.counts.regions,
              verified: event.state.counts.verified,
              objective: event.state.best?.evaluation.objective,
            })
          )
        if (event.kind === 'finished') {
          expect(event.state.counts.regions).toBeGreaterThan(previousRegions)
          expect(event.state.accounting).toBeDefined()
          console.log(
            'covering search result:',
            JSON.stringify({
              reason: event.reason,
              counts: event.state.counts,
              accounting: event.state.accounting,
              best: event.state.best?.evaluation.objective,
              seconds: Math.round(performance.now() - searchStarted) / 1000,
            })
          )
        }
      }
    }, 3600000)
  }
)
