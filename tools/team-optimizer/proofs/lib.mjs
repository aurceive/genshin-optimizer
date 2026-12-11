// Shared helpers for exact analysis of a dumped team problem (data/*.exact.json,
// written by libs/gi/ui/src/experiments/teamProblemDump.test.ts).
import { readFileSync } from 'node:fs'

export function load(path) {
  const P = JSON.parse(readFileSync(path, 'utf8'))
  const fn = new Function(P.compiled.source)()
  const keyIndex = new Map(P.compiled.keys.map((k, i) => [k, i]))
  const n = P.compiled.keys.length
  const members = P.members.map((m, mi) => {
    // member-local inputs: index list and per-artifact sparse contributions
    const mine = []
    P.compiled.keys.forEach((k, i) => {
      const [id] = JSON.parse(k)
      if (id === m.teamCharId) mine.push(i)
    })
    const contrib = (id) => {
      const a = P.artifacts[id]
      const out = []
      const s = keyIndex.get(JSON.stringify([m.teamCharId, 'artSet', a.set]))
      if (s !== undefined) out.push([s, 1])
      for (const [stat, v] of Object.entries(a.stats)) {
        const k = keyIndex.get(JSON.stringify([m.teamCharId, 'art', stat]))
        if (k !== undefined) out.push([k, v])
      }
      return out
    }
    return { ...m, mi, mine, contrib }
  })
  const sign = (i) => P.signs[P.compiled.keys[i]]
  const isSet = (i) => JSON.parse(P.compiled.keys[i])[1] === 'artSet'
  const label = (i) => {
    const [id, kind, key] = JSON.parse(P.compiled.keys[i])
    return `${members.find((m) => m.teamCharId === id).characterKey}.${kind === 'artSet' ? 'set:' : ''}${key}`
  }
  function vector(assign) {
    const v = new Float64Array(n)
    members.forEach((m, mi) => {
      for (const id of assign[mi]) for (const [k, x] of m.contrib(id)) v[k] += x
    })
    return v
  }
  const evalTeam = (assign) => fn(vector(assign))
  // every set count is only compared with 2 or 4 (so counts 2-3 and 4-5 are
  // interchangeable); checked on the compiled source
  const setVars = new Map()
  for (const m of P.compiled.source.matchAll(/const (x\d+)=v\[(\d+)\];/g))
    if (JSON.parse(P.compiled.keys[+m[2]])[1] === 'artSet')
      setVars.set(m[1], +m[2])
  for (const [x] of setVars) {
    const uses = [
      ...P.compiled.source.matchAll(new RegExp(`\\b${x}\\b(?!=)`, 'g')),
    ].length
    const thresholds = [
      ...P.compiled.source.matchAll(
        new RegExp(`\\(${x}>=\\(([\\d.]+)\\)\\)`, 'g')
      ),
    ].map((m) => +m[1])
    if (
      thresholds.length !== uses ||
      thresholds.some((t) => t !== 2 && t !== 4)
    )
      throw new Error(`Set input ${x} is used other than as a 2/4 threshold`)
  }
  return { P, fn, keyIndex, n, members, sign, isSet, label, vector, evalTeam }
}

function exclusionToAllowed(ex) {
  return new Set(
    ex?.includes(2)
      ? ex.includes(4)
        ? [0, 1]
        : [0, 1, 4, 5]
      : ex?.includes(4)
        ? [0, 1, 2, 3]
        : [0, 1, 2, 3, 4, 5]
  )
}
/** Same rule as GO's artifact set exclusion (see teamExactProof.setsAllowed). */
export function setsAllowed(sets, exclusion) {
  const counts = new Map()
  for (const s of sets) counts.set(s, (counts.get(s) ?? 0) + 1)
  const rainbow = [...counts.values()].filter((c) => c === 1).length
  if (!exclusionToAllowed(exclusion['rainbow']).has(rainbow)) return false
  for (const [set, ex] of Object.entries(exclusion)) {
    if (set === 'rainbow') continue
    if (!exclusionToAllowed(ex).has(counts.get(set) ?? 0)) return false
  }
  return true
}

const allowedCounts = (ex) =>
  ex?.includes(2)
    ? ex.includes(4)
      ? [0, 1]
      : [0, 1, 4, 5]
    : ex?.includes(4)
      ? [0, 1, 2, 3]
      : [0, 1, 2, 3, 4, 5]

/**
 * canComplete(counts, r): can a partial build with set counts `counts` (Map)
 * receive r more pieces and satisfy the member's set rules? Ignores which
 * slots hold which sets, so it only prunes truly impossible prefixes.
 */
export function makeCompleter(member, artifacts) {
  const present = [
    ...new Set(member.domains.flat().map((id) => artifacts[id].set)),
  ]
  const allow = (s) => allowedCounts(member.setExclusion[s])
  const rainbow = allowedCounts(member.setExclusion['rainbow'])
  const memo = new Map()
  // partitions of r into parts (nonincreasing)
  const partitions = (r, max = r) =>
    r === 0
      ? [[]]
      : Array.from(
          { length: Math.min(r, max) },
          (_, i) => Math.min(r, max) - i
        ).flatMap((p) => partitions(r - p, p).map((q) => [p, ...q]))
  return function canComplete(counts, r) {
    const entries = [...counts].filter(([, c]) => c > 0).sort()
    const key = JSON.stringify(entries) + '|' + r
    const hit = memo.get(key)
    if (hit !== undefined) return hit
    const used = new Set(entries.map(([s]) => s))
    const fresh = present.filter((s) => !used.has(s))
    let ok = false
    // distribute k <= r pieces over existing entries, the rest to fresh sets
    const add = new Array(entries.length).fill(0)
    const tryFresh = (rest) => {
      for (const parts of partitions(rest)) {
        // assign distinct fresh sets to parts (largest first)
        const taken = new Set()
        const assign = (j) => {
          if (j === parts.length) {
            const finals = entries.map(([, c], i) => c + add[i])
            if (!entries.every(([s], i) => allow(s).includes(finals[i])))
              return false
            const singles =
              finals.filter((c) => c === 1).length +
              parts.filter((c) => c === 1).length
            return rainbow.includes(singles)
          }
          for (const s of fresh)
            if (!taken.has(s) && allow(s).includes(parts[j])) {
              taken.add(s)
              if (assign(j + 1)) return true
              taken.delete(s)
              if (parts[j] === 1) break // all singles are alike once one fails
            }
          return false
        }
        if (assign(0)) return true
      }
      return false
    }
    const dist = (i, rest) => {
      if (ok) return
      if (i === entries.length) {
        if (tryFresh(rest)) ok = true
        return
      }
      for (let k = 0; k <= rest; k++) {
        add[i] = k
        dist(i + 1, rest - k)
      }
      add[i] = 0
    }
    dist(0, r)
    memo.set(key, ok)
    return ok
  }
}

/**
 * Exact best build of member `mi` over a base vector of the other members'
 * inputs. Branch and bound: the bound adds per-slot componentwise maxima of
 * the remaining slots, valid because the maximised output is nondecreasing in
 * every stat input of the member (checked against `signsByOutput`). Set-count
 * inputs of unknown sign are bounded by trying every reachable count.
 * opts: output (index, default 0), score(out, v) overriding it (must then be
 * declared monotone by the caller), exclude (Set of ids), forced (4-piece set
 * every build must hold), initial (prune threshold), hint (ids for ordering).
 */
export function bestBuild(ctx, mi, base, opts = {}) {
  const { fn, members, isSet, P } = ctx
  const m = members[mi]
  const output = opts.output ?? 0
  const score = opts.score ?? ((out) => out[output])
  const signs = P.signsByOutput?.[output] ?? P.signs
  const sign = (i) => signs[P.compiled.keys[i]]
  if (!opts.score)
    for (const i of m.mine)
      if (sign(i) === -1 || (sign(i) === 2 && !isSet(i)))
        throw new Error(`Not nondecreasing in ${ctx.label(i)}: ${sign(i)}`)
  const statIdx = m.mine.filter((i) => !isSet(i))
  const setIdx = m.mine.filter((i) => isSet(i))
  // a custom score must list its set inputs of unknown sign (opts.unknown)
  const unknownSets = opts.score
    ? setIdx.filter((i) => opts.unknown?.includes(i))
    : setIdx.filter((i) => sign(i) === 2)
  const exclude = opts.exclude ?? new Set()
  // largest count a set can have in an allowed build of this member
  const cap = new Map(
    setIdx.map((i) => {
      const ex = m.setExclusion[JSON.parse(P.compiled.keys[i])[2]] ?? []
      return [i, ex.includes(2) && ex.includes(4) ? 1 : ex.includes(4) ? 3 : 5]
    })
  )
  const doms = [0, 1, 2, 3, 4].map((s) =>
    m.domains[s]
      .filter((id) => !exclude.has(id))
      .map((id) => ({ id, c: m.contrib(id), set: P.artifacts[id].set }))
  )
  const hint = opts.hint ?? doms.map((d) => d[0]?.id)
  for (const [si, d] of doms.entries()) {
    const v = new Float64Array(base)
    for (const [s2, id] of hint.entries())
      if (s2 !== si && id) for (const [k, x] of m.contrib(id)) v[k] += x
    for (const a of d) {
      for (const [k, x] of a.c) v[k] += x
      a.q = score(fn(v), v)
      for (const [k, x] of a.c) v[k] -= x
    }
    d.sort((a, b) => b.q - a.q)
  }
  const sufMax = Array.from({ length: 6 }, () => new Map())
  const sufSet = Array.from({ length: 6 }, () => new Map())
  for (let s = 4; s >= 0; s--) {
    for (const i of statIdx) {
      let mx = 0
      for (const a of doms[s]) {
        const e = a.c.find(([k]) => k === i)
        if (e && e[1] > mx) mx = e[1]
      }
      sufMax[s].set(i, (sufMax[s + 1].get(i) ?? 0) + mx)
    }
    for (const i of setIdx) {
      const has = doms[s].some((a) => a.c.some(([k]) => k === i)) ? 1 : 0
      sufSet[s].set(i, (sufSet[s + 1].get(i) ?? 0) + has)
    }
  }
  let best = opts.initial ?? Number.NEGATIVE_INFINITY
  let bestIds = null
  let nodes = 0
  const v = new Float64Array(base)
  const w = new Float64Array(base.length)
  const pick = []
  // set levels: enumerate which thresholds (2, 4) the remaining pieces can
  // still cross, within the slot budget; exact over set levels, so it needs
  // no sign for set inputs
  const levelBound = (s) => {
    const r = 5 - s
    w.set(v)
    for (const i of statIdx) w[i] += sufMax[s].get(i)
    const opt = []
    for (const i of setIdx) {
      const c = v[i]
      const avail = Math.min(r, sufSet[s].get(i))
      const o = []
      if (c < 2 && cap.get(i) >= 2 && 2 - c <= avail) o.push([2, 2 - c])
      if (c < 4 && cap.get(i) >= 4 && 4 - c <= avail) o.push([4, 4 - c])
      if (o.length) opt.push([i, o])
    }
    let mx = Number.NEGATIVE_INFINITY
    const rec = (j, budget) => {
      if (j === opt.length) return void (mx = Math.max(mx, score(fn(w), w)))
      const [i, o] = opt[j]
      rec(j + 1, budget)
      for (const [to, cost] of o)
        if (cost <= budget) {
          w[i] = to
          rec(j + 1, budget - cost)
          w[i] = v[i]
        }
    }
    rec(0, r)
    return mx
  }
  const bound = (s) => {
    if (opts.setLevels !== false) return levelBound(s)
    w.set(v)
    for (const i of statIdx) w[i] += sufMax[s].get(i)
    for (const i of setIdx)
      if (!unknownSets.includes(i))
        w[i] = Math.min(cap.get(i), w[i] + sufSet[s].get(i))
    if (!unknownSets.length) return score(fn(w), w)
    let mx = Number.NEGATIVE_INFINITY
    const rec = (j) => {
      if (j === unknownSets.length)
        return void (mx = Math.max(mx, score(fn(w), w)))
      const i = unknownSets[j]
      const lo = v[i]
      const hi = Math.min(cap.get(i), lo + sufSet[s].get(i))
      // representatives of the count classes <2, 2-3, >=4 within [lo, hi]
      for (const c of new Set([lo, Math.max(lo, 2), Math.max(lo, 4)]))
        if (c <= hi) {
          w[i] = c
          rec(j + 1)
        }
      w[i] = lo
    }
    rec(0)
    return mx
  }
  const forced = opts.forced
  const canComplete = (m.completer ??= makeCompleter(m, P.artifacts))
  const setCounts = new Map()
  const rec = (s, off) => {
    nodes++
    if (s < 5 && s > 0 && !canComplete(setCounts, 5 - s)) return
    if (s === 5) {
      if (
        !setsAllowed(
          pick.map((a) => a.set),
          m.setExclusion
        )
      )
        return
      const val = score(fn(v), v)
      if (opts.collect) {
        // keep the threshold fixed and list every build above it
        if (val > best) opts.collect.push({ val, ids: pick.map((a) => a.id) })
        return
      }
      if (val > best) {
        best = val
        bestIds = pick.map((a) => a.id)
      }
      return
    }
    if (bound(s) <= best) return
    for (const a of doms[s]) {
      const o = off + (forced && a.set !== forced ? 1 : 0)
      if (o > 1) continue
      pick[s] = a
      for (const [k, x] of a.c) v[k] += x
      setCounts.set(a.set, (setCounts.get(a.set) ?? 0) + 1)
      rec(s + 1, o)
      setCounts.set(a.set, setCounts.get(a.set) - 1)
      for (const [k, x] of a.c) v[k] -= x
    }
  }
  rec(0, 0)
  return { best, ids: bestIds, nodes }
}

/** Best build of member `mi` with the other members of `assign` fixed. */
export function optimizeMember(ctx, assign, mi, opts = {}) {
  const exclude = new Set(assign.flatMap((ids, j) => (j === mi ? [] : ids)))
  const base = ctx.vector(assign.map((ids, j) => (j === mi ? [] : ids)))
  return bestBuild(ctx, mi, base, {
    exclude,
    hint: assign[mi],
    forced: opts.forcedSet?.[mi],
    initial: opts.initial,
  })
}

/** Set inputs of member `mi` whose sign is unknown in any of `outputs`. */
export function unknownSetInputs(ctx, mi, outputs) {
  const { P, members, isSet } = ctx
  return members[mi].mine.filter(
    (i) =>
      isSet(i) &&
      outputs.some((o) => P.signsByOutput[o][P.compiled.keys[i]] === 2)
  )
}

/** Input vector of one member's build (zero elsewhere). */
export function memberVector(ctx, mi, ids) {
  const v = new Float64Array(ctx.n)
  for (const id of ids)
    for (const [k, x] of ctx.members[mi].contrib(id)) v[k] += x
  return v
}

/**
 * The set that every allowed build must hold at least four pieces of, or
 * undefined. Exhaustive over the partitions of five slots: a part of size c
 * needs its own distinct set allowing count c, singles count as rainbow.
 */
export function forcedFourPieceSet(member, artifacts) {
  const present = [
    ...new Set(member.domains.flat().map((id) => artifacts[id].set)),
  ]
  const countOk = (set, c) => {
    const ex = member.setExclusion[set]
    const a = ex?.includes(2)
      ? ex.includes(4)
        ? [0, 1]
        : [0, 1, 4, 5]
      : ex?.includes(4)
        ? [0, 1, 2, 3]
        : [0, 1, 2, 3, 4, 5]
    return a.includes(c)
  }
  const r = member.setExclusion['rainbow']
  const rainbowOk = (k) =>
    (r?.includes(2)
      ? r.includes(4)
        ? [0, 1]
        : [0, 1, 4, 5]
      : r?.includes(4)
        ? [0, 1, 2, 3]
        : [0, 1, 2, 3, 4, 5]
    ).includes(k)
  const partitions = [
    [5],
    [4, 1],
    [3, 2],
    [3, 1, 1],
    [2, 2, 1],
    [2, 1, 1, 1],
    [1, 1, 1, 1, 1],
  ]
  const feasible = []
  for (const p of partitions) {
    const big = p.filter((c) => c >= 2)
    const singles = p.length - big.length
    if (!rainbowOk(singles)) continue
    // singles: need `singles` distinct sets allowing count 1, distinct from big ones
    const ones = present.filter((s) => countOk(s, 1)).length
    // assign big parts to distinct sets (small search)
    const options = big.map((c) => present.filter((s) => countOk(s, c)))
    const ok = (j, used) => {
      if (j === big.length)
        return ones - [...used].filter((s) => countOk(s, 1)).length >= singles
      return options[j].some(
        (s) => !used.has(s) && ok(j + 1, new Set([...used, s]))
      )
    }
    if (ok(0, new Set())) feasible.push({ p, options })
  }
  if (!feasible.length)
    throw new Error(`${member.characterKey}: no allowed build`)
  if (!feasible.every(({ p }) => p[0] >= 4)) return undefined
  const sets = new Set(feasible.flatMap(({ options }) => options[0]))
  return sets.size === 1 ? [...sets][0] : undefined
}

/** Coordinate descent with exact member steps; returns a local optimum. */
export function descend(ctx, start, opts = {}) {
  const assign = start.map((ids) => [...ids])
  let value =
    opts.feasible === false ? Number.NEGATIVE_INFINITY : ctx.evalTeam(assign)[0]
  for (let round = 0; round < (opts.rounds ?? 20); round++) {
    let improved = false
    for (const mi of opts.order ?? ctx.members.map((_, i) => i)) {
      const r = optimizeMember(ctx, assign, mi, { forcedSet: opts.forcedSet })
      if (r.ids && r.best > value * (1 + 1e-12)) {
        assign[mi] = r.ids
        value = r.best
        improved = true
        opts.log?.(
          `  round ${round} ${ctx.members[mi].characterKey}: ${value} (${r.nodes} nodes)`
        )
      }
    }
    if (!improved) break
  }
  return { assign, value }
}

/** Input indices output `o` depends on (through the compiled source). */
export function outputDeps(ctx, o) {
  const src = ctx.P.compiled.source
  const deps = new Map()
  for (const line of src.split('\n')) {
    const m = line.match(/^const (x\d+)=(.*);$/)
    if (!m) continue
    const d = new Set()
    for (const [, i] of m[2].matchAll(/v\[(\d+)\]/g)) d.add(+i)
    for (const [, x] of m[2].matchAll(/\b(x\d+)\b/g))
      for (const i of deps.get(x) ?? []) d.add(i)
    deps.set(m[1], d)
  }
  const r = src.match(/return \[(.*)\]/)[1].split(',')[o]
  if (r.startsWith('x')) return deps.get(r)
  const k = r.match(/v\[(\d+)\]/)
  return new Set(k ? [+k[1]] : [])
}

/**
 * Artifacts of member `mi` that another artifact of the same slot and the
 * same class (default: same set) beats or ties in every stat that `outputs`
 * read; all those stats must be nondecreasing for each output. Swapping the
 * artifact for its dominator keeps set counts (so validity) and cannot lower
 * any of the outputs, which makes dropping it exact for a relaxation that
 * ignores artifacts shared between members.
 */
export function dominatedArtifacts(ctx, mi, outputs, classOf) {
  const { P, members, isSet } = ctx
  const m = members[mi]
  const used = new Set(outputs.flatMap((o) => [...outputDeps(ctx, o)]))
  // with no set rules at all, sets the outputs never read are interchangeable
  const free = Object.keys(m.setExclusion ?? {}).length === 0
  const readSets = new Set(
    m.mine
      .filter((i) => isSet(i) && used.has(i))
      .map((i) => JSON.parse(P.compiled.keys[i])[2])
  )
  const cls =
    classOf ??
    ((id) => {
      const s = P.artifacts[id].set
      return free && !readSets.has(s) ? '(unread set)' : s
    })
  const stats = m.mine.filter((i) => !isSet(i) && used.has(i))
  for (const o of outputs) {
    const deps = outputDeps(ctx, o)
    for (const i of stats)
      if (deps.has(i) && P.signsByOutput[o][P.compiled.keys[i]] !== 1)
        throw new Error(`output ${o} not nondecreasing in ${ctx.label(i)}`)
  }
  const keys = stats.map((i) => JSON.parse(P.compiled.keys[i])[2])
  const vec = (id) => keys.map((k) => P.artifacts[id].stats[k] ?? 0)
  const dominated = new Set()
  for (const d of m.domains) {
    const groups = new Map()
    for (const id of d) {
      const c = cls(id)
      if (!groups.has(c)) groups.set(c, [])
      groups.get(c).push({ id, v: vec(id) })
    }
    for (const items of groups.values())
      for (const a of items)
        if (
          items.some(
            (b) =>
              b !== a &&
              b.v.every((x, i) => x >= a.v[i]) &&
              (b.v.some((x, i) => x > a.v[i]) || b.id < a.id)
          )
        )
          dominated.add(a.id)
  }
  return { dominated, keys }
}
