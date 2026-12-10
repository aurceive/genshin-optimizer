import { createHash } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { SandboxStorage } from '@genshin-optimizer/common/database'
import { ArtCharDatabase } from '@genshin-optimizer/gi/db'
import { getTeamDataCalc } from '../hooks/useTeamData'
import type { TeamAssignment } from './teamCandidate'
import { createTeamCandidateEvaluator } from './teamCandidate'
import { exportExactProblem } from './teamExactExport'

const exportPath = process.env['GO_TEAM_BASELINE_EXPORT']

function load() {
  const input = readFileSync(exportPath!)
  expect(createHash('sha256').update(input).digest('hex')).toBe(
    '6e6cc92315c3b2b7e58b75fe7d21aae27febc594ae8ba779d9d426472be48e15'
  )
  const db = new ArtCharDatabase(1, new SandboxStorage({}))
  db.importGOOD(JSON.parse(input.toString('utf8')), false, false, true)
  const team = db.teams.get('team_77')!
  const member = (key: string) =>
    team.loadoutData.find(
      (entry) => entry && db.teamChars.get(entry.teamCharId)?.key === key
    )!.teamCharId
  const objective = { teamCharId: member('Mitya'), customTarget: 'DMG*ERM' }
  const constraint = {
    target: { teamCharId: member('Valeriy'), customTarget: 'Fav prob' },
    minimum: 0.9397,
  }
  return { db, objective, constraint }
}

describe.skipIf(!exportPath)('exact problem export', () => {
  it.skipIf(!process.env['GO_TEAM_EXACT_DUMP'])(
    'writes the compiled problem and validates it on random assignments',
    () => {
      const { db, objective, constraint } = load()
      const problem = exportExactProblem(db, 'team_77', objective, [constraint])
      const evaluator = createTeamCandidateEvaluator(db, 'team_77', objective, [
        constraint,
      ])
      const fn = new Function(problem.compiled.source)() as (
        v: Float64Array
      ) => number[]
      const keyIndex = new Map(problem.compiled.keys.map((k, i) => [k, i]))
      function vector(assignment: TeamAssignment) {
        const v = new Float64Array(problem.compiled.keys.length)
        for (const [teamCharId, ids] of Object.entries(assignment)) {
          for (const id of ids) {
            const art = problem.artifacts[id]
            const setKey = JSON.stringify([teamCharId, 'artSet', art.set])
            if (keyIndex.has(setKey)) v[keyIndex.get(setKey)!] += 1
            for (const [stat, value] of Object.entries(art.stats)) {
              const k = JSON.stringify([teamCharId, 'art', stat])
              if (keyIndex.has(k)) v[keyIndex.get(k)!] += value
            }
          }
        }
        return v
      }
      const samples: TeamAssignment[] = [problem.initial]
      // random distinct assignments, sets unconstrained (calculator still valid)
      let seed = 12345
      const rand = (n: number) => {
        seed = (seed * 1103515245 + 12345) % 2147483648
        return seed % n
      }
      for (let s = 0; s < 60; s++) {
        const used = new Set<string>()
        const a: TeamAssignment = {}
        for (const m of problem.members) {
          a[m.teamCharId] = m.domains.map((d) => {
            for (;;) {
              const id = d[rand(d.length)]
              if (!used.has(id)) {
                used.add(id)
                return id
              }
            }
          })
        }
        samples.push(a)
      }
      let maxRel = 0
      let checkedValid = 0
      for (const a of samples) {
        const override = Object.fromEntries(
          Object.entries(a).map(([k, ids]) => [
            k,
            { art: ids.map((id) => db.arts.get(id)!) },
          ])
        )
        // Reference: the standard team calculator, without set-rule checks
        // (the formulas are defined for any set combination).
        const ref = [objective, constraint.target].map((t) => {
          const member = db.teamChars.get(t.teamCharId)!
          const index = member.customMultiTargets.findIndex(
            (c) => c.name === t.customTarget
          )
          const calc = getTeamDataCalc(
            db,
            'team_77',
            db.gender,
            t.teamCharId,
            0,
            override
          )![member.key]!.target
          return calc.get(calc.data[0].display!['custom']![index]).value
        })
        const fast = fn(vector(a))
        if (evaluator.check(a).length === 0) checkedValid++
        const rel = Math.max(
          Math.abs(fast[0] - ref[0]) / Math.abs(ref[0]),
          Math.abs(fast[1] - ref[1])
        )
        maxRel = Math.max(maxRel, rel)
      }
      const fastInitial = fn(vector(problem.initial))
      console.log(
        'compiled keys',
        problem.compiled.keys.length,
        'source length',
        problem.compiled.source.length,
        'initial',
        fastInitial,
        'maxRelDiff',
        maxRel,
        'validSamples',
        checkedValid
      )
      writeFileSync(
        process.env['GO_TEAM_EXACT_DUMP']!,
        JSON.stringify(problem, null, 1)
      )
    },
    600000
  )
})
