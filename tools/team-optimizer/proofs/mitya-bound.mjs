// Certificate: no valid team beats INCUMBENT in team_77
// "([Mitya: DMG*ERM] + [Odette: 1 big DMG]) * (1 + [Valeriy: Fav prob])".
// Run: node tools/team-optimizer/proofs/mitya-bound.mjs   (about 10 minutes)
//
// Outputs of the dump: 0 objective, 1 M = Mitya, 2 O = Odette, 3 Fav.
// The bound relaxes "no artifact on two members" and splits the team:
//  - Valeriy enters M and O only through y = atk + B * (atk_ + 2-piece ATK
//    set bonuses) and Instructor 4, and Fav only through CR and Berserker 2
//    (the collapse is checked on random teams). Her builds give exact (y, CR)
//    Pareto fronts per (Instructor 4, Berserker 2) mode.
//  - Sucrose and Odette are set to the componentwise maxima of their inputs
//    for M; M is then maximised over Mitya.
//  - O is maximised over Odette with Mitya at the componentwise maxima of what
//    O reads (Heart of the Furnace tried at 0 and 4 pieces: its sign is mixed).
// Blocks of Valeriy front points are bisected until UB <= INCUMBENT.
import {
  bestBuild,
  dominatedArtifacts,
  forcedFourPieceSet,
  load,
  makeCompleter,
  outputDeps,
  setsAllowed,
} from './lib.mjs'

const ctx = load(new URL('./data/team77-mitya.exact.json', import.meta.url))
const { P, members, keyIndex, n, fn } = ctx
const INCUMBENT_TEAM = [
  [
    'artifact_1857',
    'artifact_3805',
    'artifact_1988',
    'artifact_3660',
    'artifact_3007',
  ],
  [
    'artifact_745',
    'artifact_3898',
    'artifact_3833',
    'artifact_3841',
    'artifact_1975',
  ],
  [
    'artifact_2326',
    'artifact_135',
    'artifact_2355',
    'artifact_2395',
    'artifact_2433',
  ],
  [
    'artifact_150',
    'artifact_1313',
    'artifact_1887',
    'artifact_162',
    'artifact_165',
  ],
]
const RELAX = 1e-9
const [MITYA, ODETTE, VALERIY, SUCROSE] = [0, 1, 2, 3]
const t0 = Date.now()
const log = (...a) =>
  console.log(`[${((Date.now() - t0) / 1000).toFixed(1)}s]`, ...a)
const assert = (ok, msg) => {
  if (!ok) throw new Error(msg)
}
for (const [i, k] of ['Mitya', 'Odette', 'Valeriy', 'Sucrose'].entries())
  assert(members[i].characterKey === k, 'member order')
const idx = (mi, kind, key) => {
  const i = keyIndex.get(JSON.stringify([members[mi].teamCharId, kind, key]))
  assert(i !== undefined, `no input ${kind}.${key}`)
  return i
}
const stat = (id, k) => P.artifacts[id].stats[k] ?? 0
const add = (...vs) => {
  const r = new Float64Array(n)
  for (const v of vs) for (let i = 0; i < n; i++) r[i] += v[i]
  return r
}
let seed = 3
const rand = (k) => {
  seed = (seed * 1103515245 + 12345) % 2147483648
  return seed % k
}

// --- the incumbent: valid, artifacts distinct, value
{
  assert(
    new Set(INCUMBENT_TEAM.flat()).size === 20,
    'incumbent shares an artifact'
  )
  INCUMBENT_TEAM.forEach((ids, mi) => {
    ids.forEach((id, s) =>
      assert(
        members[mi].domains[s].includes(id),
        `incumbent ${id} not in domain`
      )
    )
    assert(
      setsAllowed(
        ids.map((id) => P.artifacts[id].set),
        members[mi].setExclusion
      ),
      `incumbent member ${mi} breaks set rules`
    )
  })
}
const INCUMBENT = ctx.evalTeam(INCUMBENT_TEAM)[0]
log('incumbent', INCUMBENT)

// --- objective shape: (M + O) * (1 + Fav)
{
  let worst = 0
  for (let t = 0; t < 2000; t++) {
    const o = ctx.evalTeam(
      members.map((m) => m.domains.map((d) => d[rand(d.length)]))
    )
    worst = Math.max(worst, Math.abs(o[0] - (o[1] + o[2]) * (1 + o[3])) / o[0])
  }
  assert(worst < 1e-12, `objective shape ${worst}`)
}

const forced = members.map((m) => forcedFourPieceSet(m, P.artifacts))
assert(forced[ODETTE] === 'HeartOfTheFurnace', 'Odette set')
// Valeriy: every set but Instructor at most 3 pieces, at most one single piece
{
  const ex = members[VALERIY].setExclusion
  for (const [k, e] of Object.entries(ex))
    assert(
      k === 'rainbow' ? String(e) === '2,4' : String(e) === '4',
      `Valeriy rule ${k}`
    )
  assert(
    !ex.Instructor && ex.HeartOfTheFurnace && ex.ADayCarvedFromRisingWinds,
    'Valeriy rules'
  )
}

// --- Valeriy collapse: y, CR, Instructor 4, Berserker 2 keep every output
const ATK_BASE = 709.2397829
const ATK2 = [
  'ADayCarvedFromRisingWinds',
  'BraveHeart',
  'DisenchantmentInDeepShadow',
  'EchoesOfAnOffering',
  'FragmentOfHarmonicWhimsy',
  'GladiatorsFinale',
  'HeartOfTheFurnace',
  'NighttimeWhispersInTheEchoingWoods',
  'ResolutionOfSojourner',
  'ScarletProof',
  'ShimenawasReminiscence',
  'UnfinishedReverie',
  'VermillionHereafter',
]
const setBonus = (c) => {
  let b = 0
  for (const s of ATK2) if ((c[s] ?? 0) >= 2) b += 0.18
  if ((c.ADayCarvedFromRisingWinds ?? 0) >= 4) b += 0.25
  if ((c.HeartOfTheFurnace ?? 0) >= 4) b += 0.12
  return b
}
function valeriyVector(y, cr, instructor, berserker) {
  const v = new Float64Array(n)
  v[idx(VALERIY, 'art', 'atk')] = y
  v[idx(VALERIY, 'art', 'critRate_')] = cr
  v[idx(VALERIY, 'artSet', 'Instructor')] = instructor ? 4 : 0
  v[idx(VALERIY, 'artSet', 'Berserker')] = berserker ? 2 : 0
  return v
}
{
  let worst = 0
  let checked = 0
  for (let s = 0; checked < 5000 && s < 400000; s++) {
    const a = members.map((m) => {
      const sets = [
        ...new Set(m.domains.flat().map((id) => P.artifacts[id].set)),
      ]
      const f = sets[rand(sets.length)]
      return m.domains.map((d) => {
        const p = d.filter((id) => P.artifacts[id].set === f)
        return p.length && rand(3) ? p[rand(p.length)] : d[rand(d.length)]
      })
    })
    if (
      !setsAllowed(
        a[VALERIY].map((id) => P.artifacts[id].set),
        members[VALERIY].setExclusion
      )
    )
      continue
    const c = {}
    for (const id of a[VALERIY])
      c[P.artifacts[id].set] = (c[P.artifacts[id].set] ?? 0) + 1
    const v = ctx.vector(a)
    const y =
      v[idx(VALERIY, 'art', 'atk')] +
      ATK_BASE * (v[idx(VALERIY, 'art', 'atk_')] + setBonus(c))
    const w = new Float64Array(v)
    for (const i of members[VALERIY].mine) w[i] = 0
    const collapsed = valeriyVector(
      y,
      v[idx(VALERIY, 'art', 'critRate_')],
      (c.Instructor ?? 0) >= 4,
      (c.Berserker ?? 0) >= 2
    )
    for (const i of members[VALERIY].mine) w[i] = collapsed[i]
    const r1 = fn(v)
    const r2 = fn(w)
    r1.forEach((x, i) => {
      worst = Math.max(worst, Math.abs(x - r2[i]) / Math.max(1, Math.abs(x)))
    })
    checked++
  }
  assert(
    checked === 5000 && worst < 1e-12,
    `collapse check ${checked} ${worst}`
  )
  log('collapse of Valeriy checked on', checked, 'random teams')
}
const fav = (cr, berserker) => {
  const c = Math.min(1, Math.max(0, 0.05 + cr + (berserker ? 0.12 : 0)))
  return 1 - (1 - c) ** 3
}
for (let k = 0; k <= 120; k++)
  for (const b of [false, true]) {
    const cr = k / 100
    assert(
      Math.abs(fn(valeriyVector(0, cr, false, b))[3] - fav(cr, b)) < 1e-12,
      `Fav formula at ${cr}`
    )
  }

// --- componentwise maxima of a member's inputs over its allowed builds; a set
// input taken at its maximum must be nondecreasing in `outputs`, or the forced
// set (always at 4+ pieces, so its level is fixed)
function componentMax(mi, keys, outputs) {
  const v = new Float64Array(n)
  for (const i of keys) {
    v[i] = bestBuild(ctx, mi, new Float64Array(n), {
      score: (_o, w) => w[i],
      forced: forced[mi],
    }).best
    const [, kind, key] = JSON.parse(P.compiled.keys[i])
    if (kind === 'artSet' && v[i] > 0 && key !== forced[mi])
      for (const o of outputs)
        assert(
          [1, undefined].includes(P.signsByOutput[o][P.compiled.keys[i]]),
          `sign of ${ctx.label(i)} in output ${o}`
        )
  }
  return v
}
for (const o of [1, 2])
  for (const mi of [SUCROSE, ODETTE])
    for (const i of members[mi].mine)
      if (!ctx.isSet(i))
        assert(
          [1, undefined].includes(P.signsByOutput[o][P.compiled.keys[i]]),
          `sign of ${ctx.label(i)}`
        )
const sucroseStar = componentMax(SUCROSE, members[SUCROSE].mine, [1, 2])
const odetteStar = componentMax(ODETTE, members[ODETTE].mine, [1])
log(
  'Sucrose* EM',
  sucroseStar[idx(SUCROSE, 'art', 'eleMas')],
  'Odette* hp',
  odetteStar[idx(ODETTE, 'art', 'hp')]
)

// --- Valeriy (y, CR) fronts. Within one slot and one set, an artifact beaten
// in both its y part and CR is dropped: the swap keeps set counts, so validity
// and set bonuses. Per CR bucket the upper corner (max y, max CR) is kept.
const valeriyPoints = (() => {
  const doms = members[VALERIY].domains.map((d) => {
    const items = d.map((id) => ({
      id,
      set: P.artifacts[id].set,
      s: stat(id, 'atk') + ATK_BASE * stat(id, 'atk_'),
      cr: stat(id, 'critRate_'),
    }))
    return items.filter(
      (a) =>
        !items.some(
          (b) =>
            b !== a &&
            b.set === a.set &&
            b.s >= a.s &&
            b.cr >= a.cr &&
            (b.s > a.s || b.cr > a.cr || b.id < a.id)
        )
    )
  })
  const completer = makeCompleter(members[VALERIY], P.artifacts)
  const modes = new Map()
  const counts = new Map()
  const pick = []
  let leaves = 0
  const rec = (s, sc, cr) => {
    if (s > 0 && !completer(counts, 5 - s)) return
    if (s === 5) {
      leaves++
      const c = Object.fromEntries(counts)
      const key = `${+((c.Instructor ?? 0) >= 4)}|${+((c.Berserker ?? 0) >= 2)}`
      if (!modes.has(key)) modes.set(key, new Map())
      const byCr = modes.get(key)
      const crKey = Math.round(cr * 1e6)
      const y = sc + ATK_BASE * setBonus(c)
      const old = byCr.get(crKey)
      if (!old) byCr.set(crKey, { y, cr, ids: pick.map((a) => a.id) })
      else {
        if (y > old.y) {
          old.y = y
          old.ids = pick.map((a) => a.id)
        }
        old.cr = Math.max(old.cr, cr)
      }
      return
    }
    for (const a of doms[s]) {
      pick[s] = a
      counts.set(a.set, (counts.get(a.set) ?? 0) + 1)
      rec(s + 1, sc + a.s, cr + a.cr)
      counts.set(a.set, counts.get(a.set) - 1)
      if (!counts.get(a.set)) counts.delete(a.set)
    }
  }
  rec(0, 0, 0)
  log('Valeriy allowed builds (after dominance)', leaves)
  return modes
})()
function valeriyFront(instructor, berserker) {
  const pts = [
    ...(valeriyPoints.get(`${+instructor}|${+berserker}`)?.values() ?? []),
  ]
  pts.sort((a, b) => b.y - a.y || b.cr - a.cr)
  const front = []
  let bestCr = Number.NEGATIVE_INFINITY
  for (const p of pts)
    if (p.cr > bestCr) {
      front.push(p)
      bestCr = p.cr
    }
  return front // y descending, CR ascending
}

// --- O bound per Instructor mode
const domO = dominatedArtifacts(ctx, ODETTE, [2]).dominated
const mityaForO = [
  idx(MITYA, 'art', 'eleMas'),
  ...[
    'AubadeOfMorningstarAndMoon',
    'FlowerOfParadiseLost',
    'GildedDreams',
    'Instructor',
    'NightOfTheSkysUnveiling',
    'WanderersTroupe',
  ].map((k) => idx(MITYA, 'artSet', k)),
]
// O reads nothing else of Mitya but Heart of the Furnace
for (const i of outputDeps(ctx, 2))
  if (members[MITYA].mine.includes(i))
    assert(
      mityaForO.includes(i) || i === idx(MITYA, 'artSet', 'HeartOfTheFurnace'),
      `O reads ${ctx.label(i)}`
    )
const mityaStarO = componentMax(MITYA, mityaForO, [2])
function oBar(instructor) {
  let best = Number.NEGATIVE_INFINITY
  for (const hotf of [0, 4]) {
    const m = new Float64Array(mityaStarO)
    m[idx(MITYA, 'artSet', 'HeartOfTheFurnace')] = hotf
    const r = bestBuild(
      ctx,
      ODETTE,
      add(m, sucroseStar, valeriyVector(0, 0, instructor, false)),
      { output: 2, forced: forced[ODETTE], exclude: domO }
    )
    best = Math.max(best, r.best)
  }
  return best
}
const O = [oBar(false), oBar(true)]
log('O bound (no Instructor 4, Instructor 4)', O)

// --- M bound for a Valeriy y and mode
const domM = dominatedArtifacts(ctx, MITYA, [1]).dominated
const mCache = new Map()
function Mbar(y, instructor) {
  const key = `${instructor}|${y}`
  if (!mCache.has(key)) {
    const base = add(
      valeriyVector(y + RELAX, 0, instructor, false),
      sucroseStar,
      odetteStar
    )
    mCache.set(
      key,
      bestBuild(ctx, MITYA, base, { output: 1, exclude: domM }).best
    )
    log(
      `  M bound at y=${y.toFixed(2)} Instructor4=${+instructor}: ${mCache.get(key).toFixed(1)}`
    )
  }
  return mCache.get(key)
}

const cut = INCUMBENT * (1 - RELAX)
const pct = (x) => `${((x / INCUMBENT - 1) * 100).toFixed(4)}%`
let worst = Number.NEGATIVE_INFINITY
for (const instructor of [true, false])
  for (const berserker of [false, true]) {
    const front = valeriyFront(instructor, berserker)
    log(
      `Valeriy front Instructor4=${instructor} Berserker2=${berserker}: ${front.length} points`
    )
    const open = front.length ? [[0, front.length - 1]] : []
    while (open.length) {
      const [i, j] = open.pop()
      const ub =
        (Mbar(front[i].y, instructor) + O[instructor ? 1 : 0]) *
        (1 + fav(front[j].cr + RELAX, berserker))
      const tag = `points ${i}..${j} y<=${front[i].y.toFixed(2)} CR<=${front[j].cr.toFixed(4)}`
      if (ub <= cut) log(`pruned ${tag}: UB ${ub.toFixed(1)} (${pct(ub)})`)
      else if (i === j) {
        worst = Math.max(worst, ub)
        log(
          `remains ${tag}: UB ${ub} (${pct(ub)}) Valeriy ${JSON.stringify(front[i].ids)}`
        )
      } else {
        const mid = (i + j) >> 1
        open.push([mid + 1, j], [i, mid])
      }
    }
  }
log(
  'largest remaining UB',
  worst,
  'incumbent',
  INCUMBENT,
  'relative gap',
  worst / INCUMBENT - 1
)
assert(worst <= INCUMBENT * (1 + 1e-9), 'not proven')
console.log(
  'PROVEN: no valid team exceeds the incumbent by more than 1e-9 (relative)'
)
