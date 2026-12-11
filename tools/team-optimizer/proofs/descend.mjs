// Coordinate descent from the exported team: each member in turn takes its
// exact best build with the others fixed.
// Run: node tools/team-optimizer/proofs/descend.mjs <data/*.exact.json>
import { descend, forcedFourPieceSet, load, setsAllowed } from './lib.mjs'

const ctx = load(process.argv[2])
const { P, members } = ctx
const forcedSet = members.map((m) => forcedFourPieceSet(m, P.artifacts))
console.log(
  'forced 4-piece sets',
  members.map((m, i) => `${m.characterKey}:${forcedSet[i] ?? '-'}`).join(' ')
)
const start = members.map((m) => P.current.assignment[m.teamCharId])
const valid = members.map((m, i) =>
  setsAllowed(
    start[i].map((id) => P.artifacts[id].set),
    m.setExclusion
  )
)
console.log('current value', ctx.evalTeam(start)[0], 'valid', valid)
const t = Date.now()
const r = descend(ctx, start, {
  forcedSet,
  log: console.log,
  feasible: valid.every(Boolean),
})
console.log('local optimum', r.value, 'seconds', (Date.now() - t) / 1000)
console.log(JSON.stringify(r.assign))
