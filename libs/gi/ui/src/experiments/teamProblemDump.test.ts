import { readFileSync, writeFileSync } from 'node:fs'
import type { TeamAssignment } from './teamCandidate'
import {
  createTeamCandidateEvaluator,
  resolveTeamTargetSpec,
} from './teamCandidate'
import {
  analyzeMonotonicity,
  exportExactProblem,
  instantiateCompiled,
} from './teamExactExport'
import { createExactContext } from './teamExactProof'
import { loadTeamProblem } from './teamProblemExport'

const problemPath = process.env['GO_TEAM_PROBLEM']
const out = process.env['GO_TEAM_EXACT_DUMP']

/**
 * Compiles an exported team problem for offline exact analysis:
 * GO_TEAM_PROBLEM=<problem file> GO_TEAM_EXACT_DUMP=<output>.
 * The dump holds the straight-line formula, member domains, set rules and
 * artifact stats; `current` is the exported team assignment. Before writing,
 * the formula is compared with the team calculator on random teams, half of
 * them biased towards four-piece sets so that set bonuses are exercised.
 * Every leaf of the objective expression is appended as an unbounded
 * pseudo-constraint (`leafOutputs`), so outputs 1.. are the real constraints
 * followed by the leaves.
 */
describe.skipIf(!problemPath || !out)(
  'exact dump of an exported problem',
  () => {
    it('writes the compiled problem', () => {
      const { problem, database } = loadTeamProblem(
        JSON.parse(readFileSync(problemPath!, 'utf8'))
      )
      const { leaves } = resolveTeamTargetSpec(
        problem.objective,
        problem.members
      )
      const constraints = [
        ...problem.constraints,
        ...leaves.map((target) => ({ target, minimum: -1e300 })),
      ]
      const exact = exportExactProblem(
        database,
        problem.teamId,
        problem.objective,
        constraints
      )
      const evaluator = createTeamCandidateEvaluator(
        database,
        problem.teamId,
        problem.objective,
        constraints
      )
      const fn = instantiateCompiled(exact.compiled.source)
      const { vector } = createExactContext({
        ...exact,
        compiled: { keys: exact.compiled.keys, source: exact.compiled.source },
      })
      let seed = 11
      const rand = (n: number) => {
        seed = (seed * 1103515245 + 12345) % 2147483648
        return seed % n
      }
      const samples = Number(process.env['GO_TEAM_DUMP_SAMPLES'] ?? 120)
      let worst = 0
      for (let s = 0; s < samples; s++) {
        const used = new Set<string>()
        const a: TeamAssignment = {}
        for (const m of exact.members) {
          const sets = [
            ...new Set(m.domains.flat().map((id) => exact.artifacts[id].set)),
          ]
          const favourite = s % 2 ? sets[rand(sets.length)] : undefined
          a[m.teamCharId] = m.domains.map((d) => {
            const preferred = d.filter(
              (id) => exact.artifacts[id].set === favourite && !used.has(id)
            )
            for (;;) {
              const id =
                preferred.length && rand(5)
                  ? preferred[rand(preferred.length)]
                  : d[rand(d.length)]
              if (!used.has(id)) {
                used.add(id)
                return id
              }
            }
          })
        }
        const reference = evaluator.evaluate(a, true)
        const values = fn(vector(a))
        ;[reference.objective, ...reference.constraints].forEach((r, i) => {
          const error = Math.abs(values[i] - r) / Math.max(1, Math.abs(r))
          worst = Math.max(worst, error)
          expect(error).toBeLessThanOrEqual(1e-9)
        })
      }
      console.log('compiled formula vs calculator', {
        samples,
        worstRelativeError: worst,
        inputs: exact.compiled.keys.length,
      })
      // sound on the box [0, 1e4] per input, which contains every real build
      const monotone = analyzeMonotonicity(exact.compiled.nodes, () => [0, 1e4])
      writeFileSync(
        out!,
        JSON.stringify({
          ...exact,
          compiled: {
            keys: exact.compiled.keys,
            source: exact.compiled.source,
          },
          signs: Object.fromEntries(monotone[0].signs),
          signsByOutput: monotone.map(({ signs }) => Object.fromEntries(signs)),
          leafOutputs: leaves,
          realConstraints: problem.constraints.length,
          current: problem.current,
        })
      )
    }, 3600000)
  }
)
