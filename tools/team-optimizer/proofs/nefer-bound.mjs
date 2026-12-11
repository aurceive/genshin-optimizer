// Certificate: no valid team beats INCUMBENT in team_64
// "([Nefer: DMG] + [Columbina: LB]) * [Columbina: ERM] * [Lauma: ERM]".
// Run: node tools/team-optimizer/proofs/nefer-bound.mjs   (about 10 minutes)
//
// Outputs of the dump: 0 objective, 1 N = Nefer DMG, 2 C = Columbina LB,
// 3 ERM_C, 4 ERM_L. The bound relaxes "no artifact on two members" and then
// splits the team:
//  - Nilou only adds total HP (Silken 4 forced): take its maximum.
//  - Lauma only adds (EM with 2-piece EM bonuses, ER with 2-piece ER bonuses,
//    Deepwood 4): enumerate her allowed builds, keep the two Pareto fronts.
//  - Columbina enters N only through total HP and Deepwood 4; N is maximised
//    over Nefer on an HP grid (an upper step function), C with Nefer at the
//    componentwise maximum of what C reads.
// Blocks of Lauma front points are bisected until UB <= INCUMBENT; points
// that survive get a fine grid and then the exact max over Nefer for every
// Columbina build still above the cut.
import {
  bestBuild,
  forcedFourPieceSet,
  load,
  makeCompleter,
  setsAllowed,
} from './lib.mjs'

const ctx = load(new URL('./data/team64-nefer.exact.json', import.meta.url))
const { P, members, keyIndex, n, fn } = ctx
const INCUMBENT_TEAM = [
  [
    'artifact_1783',
    'artifact_1639',
    'artifact_664',
    'artifact_1850',
    'artifact_3877',
  ],
  [
    'artifact_451',
    'artifact_2871',
    'artifact_1363',
    'artifact_3675',
    'artifact_834',
  ],
  [
    'artifact_1119',
    'artifact_132',
    'artifact_1121',
    'artifact_1879',
    'artifact_814',
  ],
  [
    'artifact_471',
    'artifact_1416',
    'artifact_2734',
    'artifact_3646',
    'artifact_3513',
  ],
]
const RELAX = 1e-9
const [NEFER, COL, LAUMA, NILOU] = [0, 1, 2, 3]
const t0 = Date.now()
const log = (...a) =>
  console.log(`[${((Date.now() - t0) / 1000).toFixed(1)}s]`, ...a)
const assert = (ok, msg) => {
  if (!ok) throw new Error(msg)
}
for (const [i, k] of ['Nefer', 'Columbina', 'Lauma', 'Nilou'].entries())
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
let seed = 9
const rand = (k) => {
  seed = (seed * 1103515245 + 12345) % 2147483648
  return seed % k
}

// --- the incumbent: valid, artifacts distinct, value
{
  const all = INCUMBENT_TEAM.flat()
  assert(new Set(all).size === 20, 'incumbent shares an artifact')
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

// --- objective shape: (N + C) * ERM_C * ERM_L
{
  let worst = 0
  for (let t = 0; t < 2000; t++) {
    const o = ctx.evalTeam(
      members.map((m) => m.domains.map((d) => d[rand(d.length)]))
    )
    worst = Math.max(worst, Math.abs(o[0] - (o[1] + o[2]) * o[3] * o[4]) / o[0])
  }
  assert(worst < 1e-12, `objective shape ${worst}`)
}

const forced = members.map((m) => forcedFourPieceSet(m, P.artifacts))
assert(
  forced[NEFER] === 'NightOfTheSkysUnveiling' &&
    forced[NILOU] === 'SilkenMoonsSerenade',
  'forced sets'
)
const EM2 = [
  'AubadeOfMorningstarAndMoon',
  'FlowerOfParadiseLost',
  'GildedDreams',
  'Instructor',
  'NightOfTheSkysUnveiling',
  'WanderersTroupe',
]
const ER2 = [
  'CelestialGift',
  'EmblemOfSeveredFate',
  'Scholar',
  'SilkenMoonsSerenade',
  'TheExile',
]
const NILOU_K = 15184.929315200003 // HP multiplier of hp_ in the formula
const COL_K = 14695.093175999998

// --- Lauma collapses to (EM with 2-piece EM bonuses, ER with 2-piece ER
// bonuses, Deepwood 4); Nilou to total HP (checked on random teams below)
function collapseLauma(v, counts) {
  let e = v[idx(LAUMA, 'art', 'eleMas')]
  let r = v[idx(LAUMA, 'art', 'enerRech_')]
  for (const k of EM2) if ((counts[k] ?? 0) >= 2) e += 80
  for (const k of ER2) if ((counts[k] ?? 0) >= 2) r += 0.2
  return { e, r, dw: (counts.DeepwoodMemories ?? 0) >= 4 }
}
// --- Nilou: maximum total HP
const nilouH = bestBuild(ctx, NILOU, new Float64Array(n), {
  score: (_o, w) =>
    w[idx(NILOU, 'art', 'hp')] + NILOU_K * w[idx(NILOU, 'art', 'hp_')],
  forced: forced[NILOU],
}).best
const nilouVec = new Float64Array(n)
nilouVec[idx(NILOU, 'art', 'hp')] = nilouH + RELAX
nilouVec[idx(NILOU, 'artSet', 'SilkenMoonsSerenade')] = 4
log('Nilou max HP part', nilouH)

// --- Lauma: every allowed build -> (e, r, Deepwood 4); Pareto fronts
const pairs = [[], []]
{
  const canComplete = makeCompleter(members[LAUMA], P.artifacts)
  const doms = members[LAUMA].domains.map((d) =>
    d.map((id) => ({
      id,
      set: P.artifacts[id].set,
      em: stat(id, 'eleMas'),
      er: stat(id, 'enerRech_'),
    }))
  )
  const counts = new Map()
  const pick = []
  let leaves = 0
  const rec = (s, em, er) => {
    if (s > 0 && !canComplete(counts, 5 - s)) return
    if (s === 5) {
      leaves++
      // the collapse is exact only if no set but Deepwood reaches 4 pieces
      for (const [k, c] of counts)
        assert(c < 4 || k === 'DeepwoodMemories', `Lauma ${k} x${c}`)
      const v = new Float64Array(n)
      v[idx(LAUMA, 'art', 'eleMas')] = em
      v[idx(LAUMA, 'art', 'enerRech_')] = er
      const l = collapseLauma(v, Object.fromEntries(counts))
      pairs[l.dw ? 1 : 0].push({ e: l.e, r: l.r, ids: pick.map((a) => a.id) })
      return
    }
    for (const a of doms[s]) {
      pick[s] = a
      counts.set(a.set, (counts.get(a.set) ?? 0) + 1)
      rec(s + 1, em + a.em, er + a.er)
      counts.set(a.set, counts.get(a.set) - 1)
    }
  }
  rec(0, 0, 0)
  log('Lauma allowed builds', leaves)
}
// --- collapse check on random teams: Lauma on her allowed builds, Nilou on
// Silken x4 plus any piece, the others anywhere
{
  const allLauma = [...pairs[0], ...pairs[1]]
  const silken = members[NILOU].domains.map((d) =>
    d.filter((id) => P.artifacts[id].set === 'SilkenMoonsSerenade')
  )
  let worst = 0
  for (let t = 0; t < 5000; t++) {
    const a = members.map((m) => m.domains.map((d) => d[rand(d.length)]))
    a[LAUMA] = allLauma[rand(allLauma.length)].ids
    const off = rand(5)
    a[NILOU] = members[NILOU].domains.map((d, s) =>
      s === off ? d[rand(d.length)] : silken[s][rand(silken[s].length)]
    )
    if (
      !setsAllowed(
        a[NILOU].map((id) => P.artifacts[id].set),
        members[NILOU].setExclusion
      )
    )
      continue
    const counts = {}
    for (const id of a[LAUMA])
      counts[P.artifacts[id].set] = (counts[P.artifacts[id].set] ?? 0) + 1
    const v = ctx.vector(a)
    const w = new Float64Array(v)
    const l = collapseLauma(v, counts)
    for (const i of members[LAUMA].mine) w[i] = 0
    w[idx(LAUMA, 'art', 'eleMas')] = l.e
    w[idx(LAUMA, 'art', 'enerRech_')] = l.r
    w[idx(LAUMA, 'artSet', 'DeepwoodMemories')] = l.dw ? 4 : 0
    const hN =
      v[idx(NILOU, 'art', 'hp')] + NILOU_K * v[idx(NILOU, 'art', 'hp_')]
    for (const i of members[NILOU].mine) w[i] = 0
    w[idx(NILOU, 'art', 'hp')] = hN
    w[idx(NILOU, 'artSet', 'SilkenMoonsSerenade')] = 4
    const r1 = fn(v)
    const r2 = fn(w)
    r1.forEach((x, i) => {
      worst = Math.max(worst, Math.abs(x - r2[i]) / Math.max(1, Math.abs(x)))
    })
  }
  assert(worst < 1e-12, `collapse check ${worst}`)
  log('collapse of Lauma and Nilou checked on 5000 random teams, worst', worst)
}

const fronts = pairs.map((list) => {
  list.sort((a, b) => b.r - a.r || b.e - a.e)
  const front = []
  let bestE = Number.NEGATIVE_INFINITY
  for (const p of list)
    if (p.e > bestE) {
      front.push(p)
      bestE = p.e
    }
  return front // r descending, e ascending
})
log(
  'Lauma fronts (no Deepwood 4, Deepwood 4):',
  fronts.map((f) => f.length)
)
function laumaVec(e, r, dw) {
  const v = new Float64Array(n)
  v[idx(LAUMA, 'art', 'eleMas')] = e + RELAX
  v[idx(LAUMA, 'art', 'enerRech_')] = r + RELAX
  v[idx(LAUMA, 'artSet', 'DeepwoodMemories')] = dw ? 4 : 0
  return v
}
const ERM_L = (r) => fn(laumaVec(0, r, false))[4]

// --- Nefer for C: componentwise maxima of what C reads (EM, EM sets);
// Nefer holds 4-5 Night pieces (counts 4 and 5 are equivalent)
const neferStarC = new Float64Array(n)
{
  const i = idx(NEFER, 'art', 'eleMas')
  neferStarC[i] =
    bestBuild(ctx, NEFER, new Float64Array(n), {
      score: (_o, w) => w[i],
      forced: forced[NEFER],
    }).best + RELAX
  for (const set of EM2.filter((s) => s !== 'NightOfTheSkysUnveiling')) {
    const j = idx(NEFER, 'artSet', set)
    neferStarC[j] = bestBuild(ctx, NEFER, new Float64Array(n), {
      score: (_o, w) => w[j],
      forced: forced[NEFER],
    }).best
  }
  neferStarC[idx(NEFER, 'artSet', 'NightOfTheSkysUnveiling')] = 4
  log('Nefer* for C: EM', neferStarC[i])
}

// --- Nefer for N: drop artifacts beaten within their slot and class. Her
// allowed builds are Night x4-5 plus at most one piece of any other set
// (checked), and N reads no set below 2 pieces, so any non-Night piece may
// replace another.
const neferDom = new Set()
{
  const m = members[NEFER]
  const NIGHT = 'NightOfTheSkysUnveiling'
  const ex = m.setExclusion
  assert(
    String(ex[NIGHT]) === '2' && ['2,4', '4,2'].includes(String(ex.rainbow)),
    'Nefer rules'
  )
  for (const d of m.domains)
    for (const id of d) {
      const s = P.artifacts[id].set
      assert(
        s === NIGHT || (ex[s]?.includes(2) && ex[s]?.includes(4)),
        `Nefer set ${s}`
      )
    }
  const stats = Object.entries(P.signsByOutput[1]).filter(([k]) => {
    const [id, kind] = JSON.parse(k)
    return id === m.teamCharId && kind === 'art'
  })
  for (const [k, s] of stats) assert(s === 1, `N not nondecreasing in ${k}`)
  const keys = stats.map(([k]) => JSON.parse(k)[2])
  const vec = (id) => keys.map((k) => stat(id, k))
  for (const d of m.domains)
    for (const night of [true, false]) {
      const items = d
        .filter((id) => (P.artifacts[id].set === NIGHT) === night)
        .map((id) => ({ id, v: vec(id) }))
      for (const a of items)
        if (
          items.some(
            (b) =>
              b !== a &&
              b.v.every((x, i) => x >= a.v[i]) &&
              (b.v.some((x, i) => x > a.v[i]) || b.id < a.id)
          )
        )
          neferDom.add(a.id)
    }
  log(
    'Nefer artifacts dominated for N',
    neferDom.size,
    'of',
    m.domains.flat().length
  )
}

// --- Columbina enters N only through total HP and Deepwood 4
const colHp = idx(COL, 'art', 'hp')
const colHpP = idx(COL, 'art', 'hp_')
const colDW = idx(COL, 'artSet', 'DeepwoodMemories')
const colAdv = idx(COL, 'artSet', 'Adventurer')
const colTen = idx(COL, 'artSet', 'TenacityOfTheMillelith')
const colVou = idx(COL, 'artSet', 'VourukashasGlow')
// her total HP exactly as the formula builds it
const hcOf = (w) =>
  w[colHp] +
  (w[colAdv] >= 2 ? 1000 : 0) +
  COL_K *
    (1.89 + w[colHpP] + (w[colTen] >= 2 ? 0.2 : 0) + (w[colVou] >= 2 ? 0.2 : 0))
// N reads her other sets (Silken, Night) only at >= 4 pieces, which her rules forbid
for (const k of ['SilkenMoonsSerenade', 'NightOfTheSkysUnveiling'])
  assert(
    (members[COL].setExclusion[k] ?? []).includes(4),
    `Columbina ${k} 4 allowed`
  )
const hcMax = bestBuild(ctx, COL, new Float64Array(n), {
  score: (_o, w) => hcOf(w),
}).best
const hcMin = COL_K * 1.89
log('Columbina total HP at most', hcMax.toFixed(1))
function colVecForN(h, dw) {
  const v = new Float64Array(n)
  v[colHp] = h - COL_K * 1.89 + RELAX
  v[colDW] = dw ? 4 : 0
  return v
}
const nMax = (lv, h, dw) =>
  bestBuild(ctx, NEFER, add(colVecForN(h, dw), lv, nilouVec), {
    output: 1,
    forced: forced[NEFER],
    exclude: neferDom,
  }).best

/**
 * Upper step function of N in Columbina's HP on `size` grid points, and the
 * Columbina search score o[3] * (N step + o[2]) built on it.
 */
function stepScore(lv, size) {
  const grid = Array.from(
    { length: size },
    (_, k) => hcMin + ((hcMax - hcMin) * (k + 1)) / size
  )
  const nbar = [0, 1].map((dw) => grid.map((h) => nMax(lv, h, dw)))
  const step = (h, dw) => {
    const k = grid.findIndex((g) => g >= h - 1e-9)
    return nbar[dw][k < 0 ? size - 1 : k] // past hcMax only at bound nodes
  }
  return (o, w) => o[3] * (step(hcOf(w), w[colDW] >= 4 ? 1 : 0) + o[2])
}
/** T(e) >= (N + C) * ERM_C over Nefer and Columbina for this Lauma vector. */
const T = (lv, size) =>
  bestBuild(ctx, COL, add(lv, nilouVec, neferStarC), {
    score: stepScore(lv, size),
  }).best

const cut = INCUMBENT * (1 - RELAX)
const pct = (x) => `${((x / INCUMBENT - 1) * 100).toFixed(4)}%`
// stage 1: blocks of front points, UB <= ERM_L(max r) * T(max e)
const open = []
for (const dw of [0, 1])
  if (fronts[dw].length) open.push({ dw, i: 0, j: fronts[dw].length - 1 })
const survivors = []
while (open.length) {
  const b = open.pop()
  const f = fronts[b.dw]
  const ub = ERM_L(f[b.i].r) * T(laumaVec(f[b.j].e, 0, b.dw), 16)
  const tag = `Deepwood4=${b.dw} points ${b.i}..${b.j}`
  if (ub <= cut) log(`pruned ${tag}: UB ${ub.toFixed(1)} (${pct(ub)})`)
  else if (b.i === b.j) {
    survivors.push({ dw: b.dw, point: f[b.i] })
    log(`survives ${tag}: UB ${ub.toFixed(1)} (${pct(ub)})`)
  } else {
    const mid = (b.i + b.j) >> 1
    open.push({ dw: b.dw, i: b.i, j: mid }, { dw: b.dw, i: mid + 1, j: b.j })
  }
}
// stages 2-3: a fine grid, then exact N for each Columbina build above the cut
let worst = Number.NEGATIVE_INFINITY
for (const { dw, point } of survivors) {
  const lv = laumaVec(point.e, 0, dw)
  const erml = ERM_L(point.r)
  const collect = []
  bestBuild(ctx, COL, add(lv, nilouVec, neferStarC), {
    score: stepScore(lv, 256),
    initial: cut / erml,
    collect,
  })
  log(
    `point e=${point.e} r=${point.r}: ${collect.length} Columbina builds above the cut on the fine grid`
  )
  for (const c of collect) {
    const col = ctx.vector([[], c.ids, [], []])
    const o = fn(add(col, lv, nilouVec, neferStarC))
    const ub =
      erml * o[3] * (nMax(lv, hcOf(col), col[colDW] >= 4 ? 1 : 0) + o[2])
    worst = Math.max(worst, ub)
    log(`  exact UB ${ub} (${pct(ub)}) Columbina ${JSON.stringify(c.ids)}`)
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
