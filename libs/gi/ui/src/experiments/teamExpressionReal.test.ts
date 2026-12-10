import { readFileSync } from 'node:fs'
import { SandboxStorage } from '@genshin-optimizer/common/database'
import { ArtCharDatabase } from '@genshin-optimizer/gi/db'
import type { TeamAssignment } from './teamCandidate'
import { createTeamCandidateEvaluator } from './teamCandidate'
import { exportExactProblem } from './teamExactExport'
import { evaluateTeamExpression, parseTeamExpression } from './teamExpression'

const exportPath = process.env['GO_TEAM_BASELINE_EXPORT']

describe.skipIf(!exportPath)('team expressions on the real team', () => {
  it('compiles expressions to the values of the calculator and of their parts', () => {
    const db = new ArtCharDatabase(1, new SandboxStorage({}))
    db.importGOOD(
      JSON.parse(readFileSync(exportPath!, 'utf8')),
      false,
      false,
      true
    )
    const team = db.teams.get('team_77')!
    const member = (key: string) =>
      team.loadoutData.find(
        (entry) => entry && db.teamChars.get(entry.teamCharId)?.key === key
      )!.teamCharId
    const text =
      '([Mitya: DMG*ERM] + 0.5 * [Valeriy: ATK*ERM]) * threshold([Valeriy: Fav prob], 0.9397, 1, 0)'
    const parts = [
      { teamCharId: member('Mitya'), customTarget: 'DMG*ERM' },
      { teamCharId: member('Valeriy'), customTarget: 'ATK*ERM' },
      { teamCharId: member('Valeriy'), customTarget: 'Fav prob' },
    ]
    const constraints = parts.map((target) => ({ target, minimum: -1e300 }))
    const problem = exportExactProblem(
      db,
      'team_77',
      { expression: text },
      constraints
    )
    const fn = new Function(problem.compiled.source)() as (
      v: Float64Array
    ) => number[]
    const keyIndex = new Map(problem.compiled.keys.map((k, i) => [k, i]))
    const vector = (assignment: TeamAssignment) => {
      const v = new Float64Array(problem.compiled.keys.length)
      for (const [teamCharId, ids] of Object.entries(assignment))
        for (const id of ids) {
          const art = problem.artifacts[id]
          const setKey = JSON.stringify([teamCharId, 'artSet', art.set])
          if (keyIndex.has(setKey)) v[keyIndex.get(setKey)!] += 1
          for (const [stat, value] of Object.entries(art.stats)) {
            const k = JSON.stringify([teamCharId, 'art', stat])
            if (keyIndex.has(k)) v[keyIndex.get(k)!] += value
          }
        }
      return v
    }
    const expression = parseTeamExpression(text)
    const names = ['Mitya|DMG*ERM', 'Valeriy|ATK*ERM', 'Valeriy|Fav prob']
    // the compiled expression equals the expression of its compiled parts
    let seed = 7
    const rand = (n: number) => {
      seed = (seed * 1103515245 + 12345) % 2147483648
      return seed % n
    }
    let passed = 0
    for (let s = 0; s < 200; s++) {
      const used = new Set<string>()
      const a: TeamAssignment = {}
      for (const m of problem.members)
        a[m.teamCharId] = m.domains.map((d) => {
          for (;;) {
            const id = d[rand(d.length)]
            if (!used.has(id)) {
              used.add(id)
              return id
            }
          }
        })
      const [value, ...leaves] = fn(vector(a))
      const direct = evaluateTeamExpression(
        expression,
        (c, t) => leaves[names.indexOf(`${c}|${t}`)]
      )
      expect(Math.abs(value - direct)).toBeLessThanOrEqual(
        1e-12 * Math.max(1, Math.abs(direct))
      )
      if (leaves[2] >= 0.9397) passed++
    }
    // the threshold is exercised on both sides
    expect(passed).toBeGreaterThan(0)
    expect(passed).toBeLessThan(200)
    // at the reference team the calculator agrees with the compiled formula
    const evaluator = createTeamCandidateEvaluator(
      db,
      'team_77',
      { expression: text },
      constraints
    )
    const reference = evaluator.evaluate(problem.initial)
    const compiled = fn(vector(problem.initial))
    expect(Math.abs(compiled[0] - reference.objective)).toBeLessThanOrEqual(
      1e-9 * Math.abs(reference.objective)
    )
    console.log('reference expression value', reference.objective, compiled[0])
  }, 600000)
})
