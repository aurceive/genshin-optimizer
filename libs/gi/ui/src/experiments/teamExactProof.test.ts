import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { SandboxStorage } from '@genshin-optimizer/common/database'
import { ArtCharDatabase } from '@genshin-optimizer/gi/db'
import { getTeamDataCalc } from '../hooks/useTeamData'
import type { TeamAssignment } from './teamCandidate'
import { createTeamCandidateEvaluator } from './teamCandidate'
import { analyzeMonotonicity, exportExactProblem } from './teamExactExport'
import { proveTeam77, setsAllowed } from './teamExactProof'

const exportPath = process.env['GO_TEAM_BASELINE_EXPORT']
const INCUMBENT = 8267474.407699972
const FAV_MIN = 0.9397

describe.skipIf(!exportPath)('team_77 exact top-1 certificate', () => {
  it('proves that no team beats the reference value', async () => {
    const input = readFileSync(exportPath!)
    expect(createHash('sha256').update(input).digest('hex')).toBe(
      '6e6cc92315c3b2b7e58b75fe7d21aae27febc594ae8ba779d9d426472be48e15'
    )
    const db = new ArtCharDatabase(1, new SandboxStorage({}))
    db.importGOOD(JSON.parse(input.toString('utf8')), false, false, true)
    const team = db.teams.get('team_77')!
    const memberId = (key: string) =>
      team.loadoutData.find(
        (e) => e && db.teamChars.get(e.teamCharId)?.key === key
      )!.teamCharId
    const objective = { teamCharId: memberId('Mitya'), customTarget: 'DMG*ERM' }
    const constraint = {
      target: { teamCharId: memberId('Valeriy'), customTarget: 'Fav prob' },
      minimum: FAV_MIN,
    }
    const problem = exportExactProblem(db, 'team_77', objective, [constraint])
    const evaluator = createTeamCandidateEvaluator(db, 'team_77', objective, [
      constraint,
    ])
    const A = problem.artifacts
    const byKey = Object.fromEntries(
      problem.members.map((m) => [m.characterKey, m])
    )
    const key = (id: string, kind: string, k: string) =>
      JSON.stringify([id, kind, k])

    // 1. Monotonicity of the compiled objective, proved by interval analysis.
    const maxSum = new Map<string, number>()
    for (const m of problem.members)
      for (const slot of m.domains) {
        const best = new Map<string, number>()
        for (const id of slot)
          for (const [s, v] of Object.entries(A[id].stats))
            best.set(s, Math.max(best.get(s) ?? 0, v))
        for (const [s, v] of best) {
          const k = key(m.teamCharId, 'art', s)
          maxSum.set(k, (maxSum.get(k) ?? 0) + v)
        }
      }
    const [objSigns] = analyzeMonotonicity(problem.compiled.nodes, (k) => {
      const [, kind] = JSON.parse(k)
      return kind === 'artSet' ? [0, 5] : [0, Math.max(1e7, maxSum.get(k) ?? 0)]
    })
    const sign = (member: string, stat: string) =>
      objSigns.signs.get(key(byKey[member].teamCharId, 'art', stat))
    for (const [m, s] of [
      ['Valeriy', 'atk'],
      ['Valeriy', 'atk_'],
      ['Sucrose', 'eleMas'],
      ['Odette', 'atk'],
      ['Odette', 'atk_'],
      ['Odette', 'hp'],
      ['Odette', 'hp_'],
      ['Mitya', 'critRate_'],
      ['Mitya', 'critDMG_'],
      ['Mitya', 'eleMas'],
      ['Mitya', 'enerRech_'],
    ])
      expect(sign(m, s), `${m}.${s}`).toBe(1)
    expect(sign('Valeriy', 'critRate_')).toBeUndefined()

    // 2. Run the certificate.
    const started = Date.now()
    const proof = await proveTeam77(problem, {
      favMinimum: FAV_MIN,
      incumbent: INCUMBENT,
    })
    const seconds = (Date.now() - started) / 1000

    // 3. Compiled formulas vs the standard calculator, and the Valeriy
    //    collapse identity, on structured random teams that follow the
    //    forced four-piece sets of Odette and Sucrose.
    let seed = 7
    const rand = (n: number) => {
      seed = (seed * 1103515245 + 12345) % 2147483648
      return seed % n
    }
    function randomBuild(
      member: (typeof problem.members)[number],
      used: Set<string>,
      fourSet?: string
    ) {
      const missing = member.domains.flatMap((d, slot) =>
        fourSet && !d.some((id) => A[id].set === fourSet) ? [slot] : []
      )
      if (missing.length > 1) throw new Error(`No four-piece ${fourSet}`)
      const off = missing[0] ?? rand(5)
      return member.domains.map((d, slot) => {
        const pool =
          fourSet && slot !== off ? d.filter((id) => A[id].set === fourSet) : d
        for (let t = 0; t < 1000; t++) {
          const id = pool[rand(pool.length)]
          if (!used.has(id)) {
            used.add(id)
            return id
          }
        }
        throw new Error('sampling failed')
      })
    }
    let maxDiff = 0
    let identityDiff = 0
    const sat = (v: Float64Array) => {
      const w = new Float64Array(v)
      w[
        problem.compiled.keys.indexOf(
          key(byKey['Odette'].teamCharId, 'art', 'atk')
        )
      ] += 1e7
      return w
    }
    const valeriySets = [
      'Instructor',
      'NoblesseOblige',
      'ADayCarvedFromRisingWinds',
      'HeartOfTheFurnace',
      undefined,
    ]
    for (let s = 0; s < 120; s++) {
      const used = new Set<string>()
      const a: TeamAssignment = {
        [byKey['Mitya'].teamCharId]: randomBuild(byKey['Mitya'], used),
        [byKey['Odette'].teamCharId]: randomBuild(
          byKey['Odette'],
          used,
          'HeartOfTheFurnace'
        ),
        [byKey['Valeriy'].teamCharId]: randomBuild(
          byKey['Valeriy'],
          used,
          valeriySets[s % 5]
        ),
        [byKey['Sucrose'].teamCharId]: randomBuild(
          byKey['Sucrose'],
          used,
          'ViridescentVenerer'
        ),
      }
      const override = Object.fromEntries(
        Object.entries(a).map(([k, ids]) => [
          k,
          { art: ids.map((id) => db.arts.get(id)!) },
        ])
      )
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
      const v = proof.vector(a)
      const fast = proof.fn(v)
      maxDiff = Math.max(
        maxDiff,
        Math.abs(fast[0] / ref[0] - 1),
        Math.abs(fast[1] - ref[1])
      )
      const collapsed = proof.collapseValeriy(v, a[byKey['Valeriy'].teamCharId])
      identityDiff = Math.max(
        identityDiff,
        Math.abs(proof.fn(sat(collapsed))[0] / proof.fn(sat(v))[0] - 1)
      )
      expect(
        setsAllowed(
          a[byKey['Odette'].teamCharId].map((id) => A[id].set),
          byKey['Odette'].setExclusion
        )
      ).toBe(true)
    }

    console.log(
      'exact certificate',
      JSON.stringify({
        seconds,
        timings: proof.timings,
        scanned: proof.scanned,
        sucroseMaxEM: proof.sucroseMaxEM,
        valeriy: proof.valeriyModes.map(({ best, ties }) => ({ best, ties })),
        maxUB: proof.maxUB,
        threshold: proof.threshold,
        survivors: proof.survivors.map(({ ub, byMode }) => ({ ub, byMode })),
        compiledVsCalculator: maxDiff,
        valeriyCollapseIdentity: identityDiff,
      })
    )
    expect(maxDiff).toBeLessThan(1e-12)
    expect(identityDiff).toBeLessThan(1e-12)
    // Only the reference Mitya build survives, and for it only the
    // Instructor mode reaches the reference value.
    const initial = evaluator.initial
    expect(proof.survivors).toHaveLength(1)
    expect(proof.survivors[0].ids).toEqual(initial[byKey['Mitya'].teamCharId])
    expect(proof.survivors[0].byMode[1]).toBeLessThan(proof.threshold)
    expect(proof.survivors[0].byMode[0]).toBeLessThan(INCUMBENT * (1 + 1e-9))
    expect(proof.valeriyModes[0].bestIds).toEqual(
      initial[byKey['Valeriy'].teamCharId]
    )
    expect(proof.valeriyModes[0].ties).toBe(1)
    const reference = evaluator.evaluate(initial)
    expect(reference.feasible).toBe(true)
    expect(reference.objective).toBeCloseTo(INCUMBENT, 6)
  }, 3600000)
})
