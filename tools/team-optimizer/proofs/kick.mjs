// Kick and repair: one member takes its best build ignoring the others'
// artifacts, members that lost pieces re-optimise, then coordinate descent.
// Run: node tools/team-optimizer/proofs/kick.mjs <data/*.exact.json> '<team JSON>'
import { bestBuild, descend, forcedFourPieceSet, load } from './lib.mjs'

const ctx = load(process.argv[2])
const { P, members } = ctx
const forcedSet = members.map((m) => forcedFourPieceSet(m, P.artifacts))
let best = JSON.parse(process.argv[3])
let value = ctx.evalTeam(best)[0]
console.log('start', value)
const t = Date.now()
for (let pass = 0; pass < 3; pass++) {
  let improved = false
  for (let mi = 0; mi < 4; mi++) {
    // member mi takes its best build ignoring the others' artifacts
    const base = ctx.vector(best.map((ids, j) => (j === mi ? [] : ids)))
    const r = bestBuild(ctx, mi, base, {
      hint: best[mi],
      forced: forcedSet[mi],
    })
    if (!r.ids) continue
    const taken = new Set(r.ids)
    const start = best.map((ids, j) => (j === mi ? r.ids : ids))
    // repair: members that lost artifacts re-optimise first
    const order = [...members.keys()].filter(
      (j) => j !== mi && best[j].some((id) => taken.has(id))
    )
    let assign = start
    for (const j of order) {
      const others = new Set(assign.flatMap((ids, k) => (k === j ? [] : ids)))
      const b = bestBuild(
        ctx,
        j,
        ctx.vector(assign.map((ids, k) => (k === j ? [] : ids))),
        {
          exclude: others,
          hint:
            assign[j].filter((id) => !others.has(id)).length === 5
              ? assign[j]
              : undefined,
          forced: forcedSet[j],
        }
      )
      if (!b.ids) {
        assign = null
        break
      }
      assign = assign.map((ids, k) => (k === j ? b.ids : ids))
    }
    if (!assign) continue
    const d = descend(ctx, assign, { forcedSet })
    console.log(`  kick ${members[mi].characterKey}: ${d.value}`)
    if (d.value > value * (1 + 1e-12)) {
      best = d.assign
      value = d.value
      improved = true
      console.log('    improved', value)
    }
  }
  if (!improved) break
}
console.log('best', value, 'seconds', (Date.now() - t) / 1000)
console.log(JSON.stringify(best))
