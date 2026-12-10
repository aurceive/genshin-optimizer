import type { ArtifactSetKey } from '@genshin-optimizer/gi/consts'
import type { ArtSetExclusion } from '@genshin-optimizer/gi/db'
import type { exportExactProblem } from './teamExactExport'
import { instantiateCompiled } from './teamExactExport'
import { inferRequiredFourPieceSet } from './teamTargetSetInference'

export type ExactProblem = Omit<
  ReturnType<typeof exportExactProblem>,
  'compiled'
> & {
  compiled: { keys: string[]; source: string }
}
type Art = ExactProblem['artifacts'][string]

function exclusionToAllowed(ex: number[] | undefined): Set<number> {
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
export function setsAllowed(
  sets: readonly string[],
  exclusion: Record<string, number[]>
) {
  const counts = new Map<string, number>()
  for (const s of sets) counts.set(s, (counts.get(s) ?? 0) + 1)
  const rainbow = [...counts.values()].filter((c) => c === 1).length
  if (!exclusionToAllowed(exclusion['rainbow']).has(rainbow)) return false
  for (const [set, ex] of Object.entries(exclusion)) {
    if (set === 'rainbow') continue
    if (!exclusionToAllowed(ex).has(counts.get(set) ?? 0)) return false
  }
  return true
}

export function createExactContext(problem: ExactProblem) {
  const fn = instantiateCompiled(problem.compiled.source)
  const keyIndex = new Map(problem.compiled.keys.map((k, i) => [k, i]))
  const member = (key: string) => {
    const m = problem.members.find((x) => x.characterKey === key)
    if (!m) throw new Error(`Missing ${key}`)
    return m
  }
  const ki = (teamCharId: string, kind: 'art' | 'artSet', key: string) =>
    keyIndex.get(JSON.stringify([teamCharId, kind, key]))
  function vector(assignment: Record<string, readonly string[]>) {
    const v = new Float64Array(problem.compiled.keys.length)
    for (const [teamCharId, ids] of Object.entries(assignment))
      for (const id of ids) {
        const art = problem.artifacts[id]
        const s = ki(teamCharId, 'artSet', art.set)
        if (s !== undefined) v[s] += 1
        for (const [stat, value] of Object.entries(art.stats)) {
          const k = ki(teamCharId, 'art', stat)
          if (k !== undefined) v[k] += value
        }
      }
    return v
  }
  return { fn, keyIndex, ki, member, vector }
}

const stat = (a: Art, k: string) => a.stats[k] ?? 0

/**
 * Exhaustive top-1 certificate for the team_77 `DMG*ERM` task. Every step is
 * a relaxation (a superset of the feasible set or a monotone upper bound), so
 * a Mitya build m can be excluded when UB(m) <= threshold. Assumptions are
 * listed in TEAM_OPTIMIZER.md and partially re-checked by the caller.
 */
export async function proveTeam77(
  problem: ExactProblem,
  options: {
    favMinimum: number
    incumbent: number
    relax?: number
    threads?: number
  }
) {
  const { fn, ki, member, vector } = createExactContext(problem)
  const A = problem.artifacts
  const relax = options.relax ?? 1e-9
  const mitya = member('Mitya')
  const valeriy = member('Valeriy')
  const sucrose = member('Sucrose')
  const odette = member('Odette')
  const ATK_BASE = 709.2397829

  // --- Sucrose: maximum EM over all builds allowed by her set rules.
  const timings: Record<string, number> = {}
  let phase = Date.now()
  const mark = (name: string) => {
    timings[name] = (Date.now() - phase) / 1000
    phase = Date.now()
  }
  let sucroseMaxEM = Number.NEGATIVE_INFINITY
  {
    const doms = sucrose.domains.map((d) =>
      d
        .map((id) => ({ id, a: A[id] }))
        .sort((x, y) => stat(y.a, 'eleMas') - stat(x.a, 'eleMas'))
    )
    const suf = [0, 0, 0, 0, 0, 0]
    for (let i = 4; i >= 0; i--)
      suf[i] = suf[i + 1] + stat(doms[i][0].a, 'eleMas')
    // Proven sufficient set inference: every allowed build has >= 4 pieces
    // of `required`, so a prefix with two other pieces cannot be completed.
    const required = inferRequiredFourPieceSet(
      sucrose.domains.map(
        (d) => new Set(d.map((id) => A[id].set as ArtifactSetKey))
      ),
      sucrose.setExclusion as ArtSetExclusion
    )
    if (!required) throw new Error('Expected a forced four-piece set')
    const pick: string[] = []
    const rec = (i: number, em: number) => {
      if (pick.slice(0, i).filter((id) => A[id].set !== required).length > 1)
        return
      if (i === 5) {
        if (
          setsAllowed(
            pick.map((id) => A[id].set),
            sucrose.setExclusion
          )
        )
          sucroseMaxEM = Math.max(sucroseMaxEM, em)
        return
      }
      for (const { id, a } of doms[i]) {
        const e = em + stat(a, 'eleMas')
        if (e + suf[i + 1] <= sucroseMaxEM) break
        pick[i] = id
        rec(i + 1, e)
      }
    }
    rec(0, 0)
  }

  // --- Valeriy: max of ATK expression x52 under relaxed Fav prob, per mode.
  const V2 = [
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
  const setAtk = (c: Record<string, number>) => {
    let b = 0
    for (const s of V2) if ((c[s] ?? 0) >= 2) b += 0.18
    if ((c['ADayCarvedFromRisingWinds'] ?? 0) >= 4) b += 0.25
    if ((c['HeartOfTheFurnace'] ?? 0) >= 4) b += 0.12
    if ((c['NoblesseOblige'] ?? 0) >= 4) b += 0.2
    return b
  }
  const favProb = (cr: number, berserker: boolean) => {
    const c = Math.min(1, Math.max(0, 0.05 + cr + (berserker ? 0.12 : 0)))
    const q = 1 + -1 * c
    return 1 + -1 * q * q * q
  }
  const favRelaxed = options.favMinimum - relax
  function valeriyMax(instructor: boolean) {
    const order = [2, 3, 4, 0, 1]
    const doms = order.map((s) =>
      valeriy.domains[s]
        .map((id) => ({
          id,
          set: A[id].set,
          score: stat(A[id], 'atk') + ATK_BASE * stat(A[id], 'atk_'),
          cr: stat(A[id], 'critRate_'),
        }))
        .sort((a, b) => b.score - a.score)
    )
    const sufS = [0, 0, 0, 0, 0, 0]
    const sufC = [0, 0, 0, 0, 0, 0]
    for (let i = 4; i >= 0; i--) {
      sufS[i] = sufS[i + 1] + doms[i][0].score
      sufC[i] = sufC[i + 1] + Math.max(...doms[i].map((x) => x.cr))
    }
    const cMin = 1 - Math.cbrt(1 - favRelaxed) - relax
    const MAXSET = 0.43 * ATK_BASE // ADayCarved 2+4: the largest x50 set bonus
    let best = Number.NEGATIVE_INFINITY
    let bestIds: string[] = []
    let ties = 0
    const counts: Record<string, number> = {}
    const pick: string[] = []
    const rec = (i: number, score: number, cr: number, other: number) => {
      if (i === 5) {
        if ((counts['Instructor'] ?? 0) >= 4 !== instructor) return
        if (favProb(cr, (counts['Berserker'] ?? 0) >= 2) < favRelaxed) return
        const x52 = score + ATK_BASE * (1.24 + setAtk(counts))
        if (x52 > best + 1e-9) {
          best = x52
          ties = 1
          bestIds = order.map((_, k) => pick[order.indexOf(k)])
        } else if (x52 >= best - 1e-9) ties++
        return
      }
      for (const x of doms[i]) {
        const s2 = score + x.score
        if (s2 + sufS[i + 1] + 1.24 * ATK_BASE + MAXSET < best - 1e-6) break
        if (0.17 + cr + x.cr + sufC[i + 1] < cMin) continue
        const o2 = other + (x.set === 'Instructor' ? 0 : 1)
        if (instructor && o2 > 1) continue
        pick[i] = x.id
        counts[x.set] = (counts[x.set] ?? 0) + 1
        rec(i + 1, s2, cr + x.cr, o2)
        counts[x.set]--
      }
    }
    rec(0, 0, 0, 0)
    return { best, bestIds, ties }
  }
  mark('sucrose')
  const valeriyModes = [valeriyMax(true), valeriyMax(false)]
  mark('valeriy')

  // --- Optimistic vectors for the non-core members (one per Valeriy mode).
  const bases = valeriyModes.map(({ best }, i) => {
    const v = new Float64Array(problem.compiled.keys.length)
    const set = (idx: number | undefined, value: number) => {
      if (idx === undefined) throw new Error('Unknown input')
      v[idx] = value
    }
    set(ki(sucrose.teamCharId, 'artSet', 'ViridescentVenerer'), 4)
    set(ki(sucrose.teamCharId, 'art', 'eleMas'), sucroseMaxEM + relax)
    set(ki(odette.teamCharId, 'artSet', 'HeartOfTheFurnace'), 4)
    set(ki(odette.teamCharId, 'art', 'atk'), 1e7) // saturates min(0.14, .)
    set(ki(valeriy.teamCharId, 'art', 'atk'), best + relax - 1.24 * ATK_BASE)
    if (i === 0) set(ki(valeriy.teamCharId, 'artSet', 'Instructor'), 4)
    return v
  })

  // --- Exhaustive scan of Mitya builds.
  const mid = mitya.teamCharId
  const iCD = ki(mid, 'art', 'critDMG_')!
  const iCR = ki(mid, 'art', 'critRate_')!
  const iEM = ki(mid, 'art', 'eleMas')!
  const iER = ki(mid, 'art', 'enerRech_')!
  const doms = mitya.domains.map((d) =>
    d.map((id) => ({
      id,
      set: ki(mid, 'artSet', A[id].set) ?? -1,
      cd: stat(A[id], 'critDMG_'),
      cr: stat(A[id], 'critRate_'),
      em: stat(A[id], 'eleMas'),
      er: stat(A[id], 'enerRech_'),
    }))
  )
  const threshold = options.incumbent * (1 - relax)
  const { survivors, scanned, maxUB } = await scanCore({
    source: problem.compiled.source,
    bases: bases.map((v) => [...v]),
    doms,
    indices: [iCD, iCR, iEM, iER],
    threshold,
    threads: options.threads,
  })
  mark('coreScan')

  // Collapse identity used for Valeriy: F depends on atk, atk_ and the x50
  // set counts only through x52. Returned for randomized checking.
  function collapseValeriy(v: Float64Array, valeriyIds: string[]) {
    const counts: Record<string, number> = {}
    let score = 0
    for (const id of valeriyIds) {
      counts[A[id].set] = (counts[A[id].set] ?? 0) + 1
      score += stat(A[id], 'atk') + ATK_BASE * stat(A[id], 'atk_')
    }
    const x52 = score + ATK_BASE * (1.24 + setAtk(counts))
    const w = new Float64Array(v)
    const cleared: ['art' | 'artSet', string][] = [
      ['art', 'atk'],
      ['art', 'atk_'],
      ...[...V2, 'NoblesseOblige'].map((s): ['art' | 'artSet', string] => [
        'artSet',
        s,
      ]),
    ]
    for (const k of cleared) {
      const idx = ki(valeriy.teamCharId, k[0], k[1])
      if (idx !== undefined) w[idx] = 0
    }
    w[ki(valeriy.teamCharId, 'art', 'atk')!] = x52 - 1.24 * ATK_BASE
    return w
  }

  return {
    timings,
    sucroseMaxEM,
    valeriyModes,
    scanned,
    maxUB,
    threshold,
    survivors,
    collapseValeriy,
    vector,
    fn,
  }
}

type CoreItem = {
  id: string
  set: number
  cd: number
  cr: number
  em: number
  er: number
}

/**
 * Worker body: enumerate every combination of the five core slots whose
 * first slot is `first`, evaluate UB per base vector and keep survivors.
 * Plain JS so it runs in `worker_threads` without a TS loader.
 */
const coreWorkerSource = `
const { parentPort } = require('node:worker_threads')
let fn, bases, doms, idx, threshold
parentPort.on('message', (msg) => {
  if (msg.init) {
    fn = new Function(msg.init.source)()
    bases = msg.init.bases.map((b) => Float64Array.from(b))
    doms = msg.init.doms
    idx = msg.init.indices
    threshold = msg.init.threshold
    return
  }
  const a0 = doms[0][msg.first]
  const [iCD, iCR, iEM, iER] = idx
  const survivors = []
  let scanned = 0, maxUB = -Infinity
  for (const a1 of doms[1]) for (const a2 of doms[2]) for (const a3 of doms[3]) for (const a4 of doms[4]) {
    scanned++
    const picks = [a0, a1, a2, a3, a4]
    const byMode = bases.map((v) => {
      v[iCD] = a0.cd + a1.cd + a2.cd + a3.cd + a4.cd
      v[iCR] = a0.cr + a1.cr + a2.cr + a3.cr + a4.cr
      v[iEM] = a0.em + a1.em + a2.em + a3.em + a4.em
      v[iER] = a0.er + a1.er + a2.er + a3.er + a4.er
      for (const p of picks) if (p.set >= 0) v[p.set]++
      const r = fn(v)[0]
      for (const p of picks) if (p.set >= 0) v[p.set]--
      return r
    })
    const ub = Math.max(...byMode)
    if (ub > maxUB) maxUB = ub
    if (ub > threshold) survivors.push({ ids: picks.map((p) => p.id), ub, byMode })
  }
  parentPort.postMessage({ survivors, scanned, maxUB })
})
`

/** Exhaustive parallel scan of all core builds (one task per first-slot item). */
export async function scanCore(input: {
  source: string
  bases: number[][]
  doms: CoreItem[][]
  indices: number[]
  threshold: number
  threads?: number
}) {
  const { Worker } = await import('node:worker_threads')
  const { availableParallelism } = await import('node:os')
  const threads = Math.max(
    1,
    Math.min(input.threads ?? availableParallelism() - 2, input.doms[0].length)
  )
  const survivors: { ids: string[]; ub: number; byMode: number[] }[] = []
  let scanned = 0
  let maxUB = Number.NEGATIVE_INFINITY
  let next = 0
  const { threads: _threads, ...init } = input
  void _threads
  await Promise.all(
    Array.from({ length: threads }, async () => {
      const worker = new Worker(coreWorkerSource, { eval: true })
      try {
        worker.postMessage({ init })
        while (next < input.doms[0].length) {
          const first = next++
          const result = await new Promise<{
            survivors: typeof survivors
            scanned: number
            maxUB: number
          }>((resolve, reject) => {
            worker.once('message', resolve)
            worker.once('error', reject)
            worker.postMessage({ first })
          })
          worker.removeAllListeners('error')
          survivors.push(...result.survivors)
          scanned += result.scanned
          maxUB = Math.max(maxUB, result.maxUB)
        }
      } finally {
        await worker.terminate()
      }
    })
  )
  survivors.sort((a, b) => b.ub - a.ub)
  return { survivors, scanned, maxUB }
}
