import { createHash } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { SandboxStorage } from '@genshin-optimizer/common/database'
import { allArtifactSlotKeys } from '@genshin-optimizer/gi/consts'
import { ArtCharDatabase } from '@genshin-optimizer/gi/db'
import { createTeamCandidateEvaluator } from './teamCandidate'
import {
  artifactInputValues,
  evaluateDependencyGraph,
  extractTeamDependencyGraph,
} from './teamDependencyGraph'
import { collectRootDependencies } from './teamGraphAnalysis'
import { constructTargetCandidates } from './teamTargetedConstruction'
import { inferRequiredFourPieceSet } from './teamTargetSetInference'

describe.skipIf(!process.env['GO_TEAM_BASELINE_EXPORT'])(
  'private target research',
  () => {
    it('describes the target domains and dependency structure', () => {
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
      const target = { teamCharId: member('Valeriy'), customTarget: 'Fav prob' }
      const evaluator = createTeamCandidateEvaluator(db, 'team_77', objective, [
        { target, minimum: 0.9397 },
      ])
      const graph = extractTeamDependencyGraph(db, 'team_77', [
        objective,
        target,
      ])
      const dependencies = collectRootDependencies(graph)
      const visited = new Set<number>()
      const constraintOperations: Record<string, number> = {}
      const pending = [graph.roots[1]]
      while (pending.length) {
        const id = pending.pop()!
        if (visited.has(id)) continue
        visited.add(id)
        const node = graph.nodes[id]
        constraintOperations[node.operation] =
          (constraintOperations[node.operation] ?? 0) + 1
        pending.push(...node.operands, ...Object.values(node.table ?? {}))
      }
      const byMember = evaluator.members.map(
        ({ teamCharId, characterKey }) => ({
          member: characterKey,
          counts: allArtifactSlotKeys.map(
            (slot) => evaluator.domains[teamCharId][slot].length
          ),
          setCounts: allArtifactSlotKeys.map(
            (slot) =>
              new Set(
                evaluator.domains[teamCharId][slot].map((art) => art.setKey)
              ).size
          ),
          requiredFour: inferRequiredFourPieceSet(
            allArtifactSlotKeys.map(
              (slot) =>
                new Set(
                  evaluator.domains[teamCharId][slot].map((art) => art.setKey)
                )
            ),
            evaluator.setExclusions[teamCharId]
          ),
          dependencies: dependencies.map(
            ({ dynamicKeys }) =>
              dynamicKeys.filter((key) => JSON.parse(key)[0] === teamCharId)
                .length
          ),
        })
      )
      expect(
        byMember.every(({ counts }) => counts.every((count) => count > 0))
      ).toBe(true)
      console.log(
        'target structure:',
        JSON.stringify({
          byMember,
          graphNodes: graph.nodes.length,
          missingComparisonReads: dependencies.map(
            ({ nanComparisonReads }) => nanComparisonReads.length
          ),
          constraintOperations,
          constraintInputs: dependencies[1].dynamicKeys.map((key) => {
            const [, kind, stat] = JSON.parse(key)
            return [kind, stat]
          }),
        })
      )
    }, 120000)

    it.skipIf(!process.env['GO_TEAM_VERIFY_RESULT'])(
      'rechecks a saved candidate against the original snapshot',
      () => {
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
        const verifier = createTeamCandidateEvaluator(
          db,
          'team_77',
          { teamCharId: member('Mitya'), customTarget: 'DMG*ERM' },
          [
            {
              target: {
                teamCharId: member('Valeriy'),
                customTarget: 'Fav prob',
              },
              minimum: 0.9397,
            },
          ]
        )
        const saved = JSON.parse(
          readFileSync(process.env['GO_TEAM_VERIFY_RESULT']!, 'utf8')
        )
        expect(verifier.check(saved.assignment)).toEqual([])
        const evaluation = verifier.evaluate(saved.assignment)
        expect(evaluation).toEqual(saved.evaluation)
        expect(evaluation.feasible).toBe(true)
        const objective = {
          teamCharId: member('Mitya'),
          customTarget: 'DMG*ERM',
        }
        const target = {
          teamCharId: member('Valeriy'),
          customTarget: 'Fav prob',
        }
        const graph = extractTeamDependencyGraph(db, 'team_77', [
          objective,
          target,
        ])
        const inputs: Record<string, number> = {}
        for (const { teamCharId } of verifier.members) {
          const artifacts = saved.assignment[teamCharId].map((id: string) => {
            const artifact = db.arts.get(id)
            if (!artifact) throw new Error('Saved artifact missing')
            return artifact
          })
          Object.assign(inputs, artifactInputValues(teamCharId, artifacts))
        }
        const projection = evaluateDependencyGraph(graph, inputs)
        console.log(
          'saved candidate verified:',
          JSON.stringify({
            objective: evaluation.objective,
            constraint: evaluation.constraints[0],
            projection,
          })
        )
      },
      120000
    )

    it('constructs and independently verifies bounded team proposals', async () => {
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
      const width = Number(process.env['GO_TEAM_BEAM_WIDTH'] ?? 24)
      const maxCandidatesPerSlot = Number(
        process.env['GO_TEAM_BEAM_CANDIDATES'] ?? 40
      )
      const perParent = Number(process.env['GO_TEAM_BEAM_PER_PARENT'] ?? 4)
      const rounds = Number(process.env['GO_TEAM_ROUNDS'] ?? 1)
      const projection = process.env['GO_TEAM_PROJECTION'] ?? 'average'
      if (projection !== 'average' && projection !== 'ranked')
        throw new Error('Invalid projection')
      let verified = 0
      let feasible = 0
      let best: number | undefined
      const started = performance.now()
      const run = async (
        memberOrder: 'constraint-first' | 'objective-first' | 'support-first',
        objectiveSetPlan?: number,
        objectivePairPlan?: number
      ) => {
        const before = verified
        const pairAssignments: string[][] = []
        const result = await constructTargetCandidates(
          db,
          'team_77',
          objective,
          constraints,
          {
            width,
            perParent,
            rounds,
            rotateOrders: process.env['GO_TEAM_ROTATE_ORDERS'] === '1',
            maxCandidatesPerSlot,
            objectiveSetPlan,
            objectivePairPlan,
            memberOrder,
            projection,
            onRound: (round, best) =>
              console.log(
                'target construction round:',
                JSON.stringify({ round, best })
              ),
            onVerified: (assignment, evaluation) => {
              expect(verifier.check(assignment)).toEqual([])
              expect(verifier.evaluate(assignment)).toEqual(evaluation)
              if (objectivePairPlan !== undefined)
                pairAssignments.push(assignment[objective.teamCharId])
              verified++
              if (!evaluation.feasible) return
              feasible++
              if (best !== undefined && evaluation.objective <= best) return
              best = evaluation.objective
              const output = process.env['GO_TEAM_TARGET_RESULT']
              if (output)
                writeFileSync(
                  output,
                  JSON.stringify({ assignment, evaluation }, null, 2)
                )
              console.log(
                'beam improvement:',
                JSON.stringify({
                  verified,
                  objective: best,
                  constraint: evaluation.constraints[0],
                })
              )
            },
          }
        )
        expect(result.proposed).toBe(verified - before)
        if (objectivePairPlan !== undefined) {
          const setsById = new Map(
            allArtifactSlotKeys.flatMap((slot) =>
              verifier.domains[objective.teamCharId][slot].map((artifact) => [
                artifact.id,
                artifact.setKey,
              ])
            )
          )
          for (const assignment of pairAssignments)
            for (const set of result.pairPlans[objectivePairPlan].sets)
              expect(
                assignment.filter((id) => setsById.get(id) === set).length
              ).toBeGreaterThanOrEqual(2)
        }
        console.log(
          'target set plan:',
          JSON.stringify({
            objectiveSetPlan,
            objectivePairPlan,
            memberOrder,
            set:
              objectiveSetPlan === undefined
                ? undefined
                : result.plans[objectiveSetPlan].set,
            pair:
              objectivePairPlan === undefined
                ? undefined
                : result.pairPlans[objectivePairPlan].sets,
            proposed: result.proposed,
            best: result.best?.evaluation.objective,
          })
        )
        return result
      }
      const order = process.env['GO_TEAM_MEMBER_ORDER'] ?? 'constraint-first'
      if (
        order !== 'constraint-first' &&
        order !== 'objective-first' &&
        order !== 'support-first'
      )
        throw new Error('Invalid member order')
      const singleFour = process.env['GO_TEAM_SINGLE_SET_PLAN']
      const singlePair = process.env['GO_TEAM_SINGLE_PAIR_PLAN']
      const initial = await run(
        order,
        singleFour === undefined ? undefined : Number(singleFour),
        singlePair === undefined ? undefined : Number(singlePair)
      )
      if (process.env['GO_TEAM_COMPARE_ORDERS']) {
        await run('objective-first')
        await run('support-first')
      }
      const count = Number(process.env['GO_TEAM_SET_PLAN_COUNT'] ?? 0)
      const start = Number(process.env['GO_TEAM_SET_PLAN_START'] ?? 0)
      if (
        !Number.isSafeInteger(count) ||
        count < 0 ||
        !Number.isSafeInteger(start) ||
        start < 0
      )
        throw new Error('Invalid set plan count')
      for (
        let i = start;
        i < Math.min(start + count, initial.plans.length);
        i++
      ) {
        await run('constraint-first', i)
      }
      const pairCount = Number(process.env['GO_TEAM_PAIR_PLAN_COUNT'] ?? 0)
      const pairStart = Number(process.env['GO_TEAM_PAIR_PLAN_START'] ?? 0)
      if (
        !Number.isSafeInteger(pairCount) ||
        pairCount < 0 ||
        !Number.isSafeInteger(pairStart) ||
        pairStart < 0
      )
        throw new Error('Invalid pair plan count')
      for (
        let i = pairStart;
        i < Math.min(pairStart + pairCount, initial.pairPlans.length);
        i++
      ) {
        await run('objective-first', undefined, i)
      }
      console.log(
        'target beam result:',
        JSON.stringify({
          width,
          perParent,
          projection,
          maxCandidatesPerSlot,
          plans: initial.plans.length,
          pairPlans: initial.pairPlans.length,
          proposed: verified,
          feasible,
          best,
          elapsedMs: performance.now() - started,
        })
      )
    }, 600000)
  }
)
