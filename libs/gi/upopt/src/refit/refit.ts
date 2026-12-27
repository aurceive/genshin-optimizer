import type { ArtifactSlotKey, SubstatKey } from '@genshin-optimizer/gi/consts'
import {
  allArtifactSetKeys,
  allArtifactSlotKeys,
} from '@genshin-optimizer/gi/consts'
import type { ICachedArtifact } from '@genshin-optimizer/gi/db'
import type { DynStat } from '@genshin-optimizer/gi/solver'
import {
  compileTargets,
  inputDirections,
  type SetRules,
  setsAllowed,
} from '@genshin-optimizer/gi/team-solver'
import type { OptNode } from '@genshin-optimizer/gi/wr'
import { forEachNodes } from '@genshin-optimizer/gi/wr'
import { deduplicate } from '../deduplicate'
import { evalMarkovNode } from '../markov-tree/evaluation'
import { makeObjective } from '../markov-tree/makeObjective'
import {
  accumulateEvaluations,
  artToStats,
  type Build,
  dustReshape,
  expandNodes,
  levelUpArtifact,
} from '../upOpt'

/** An artifact to level up, or to reshape. */
export type RefitUpgrade = {
  art: ICachedArtifact
  reshape?: { affixes: SubstatKey[]; mintotal: number }
}

export type RefitInput = {
  /** The objective, then the constrained targets, as read by `makeObjective`. */
  nodes: OptNode[]
  /** The least allowed value of `nodes[i + 1]`. */
  minima: number[]
  current: Build
  /** Finished artifacts that may go to the other slots. */
  pool: ICachedArtifact[]
  upgrades: RefitUpgrade[]
  /** Without rules, every combination of sets is allowed. */
  rules?: SetRules
}

export type BuildIds = Partial<Record<ArtifactSlotKey, string>>

export type RefitResult = {
  /** The value of the current build. */
  current: number
  /** The best value without any upgrade, and a build that has it. */
  value: number
  best: BuildIds
  /**
   * For each upgrade the build to put it in, without the upgraded slot;
   * undefined if the set rules allow none.
   */
  bases: (BuildIds | undefined)[]
}

/** A set bonus that changes the target by less is ignored. */
const LEAST_BONUS = 1e-4
/** Builds kept for each kind of upgrade. */
const MOST_COMPLEMENTS = 400
/** How much more a build must promise to be worth changing more artifacts. */
const WORTH_CHANGING = 1.05
const LEAST_GAIN = 1e-5
/** A build that misses a minimum is below all that do not. */
const MISSED = -1e100

const SLOTS = allArtifactSlotKeys.map((_, i) => i)

type Piece = { id: string; set: string; v: Float64Array }
/** By slot; a slot is empty if the pool has nothing for it. */
type Pieces = (Piece | undefined)[]

/** Ways to choose `k` of the slots. */
const choose = (slots: number[], k: number): number[][] =>
  k <= 0
    ? [[]]
    : slots.flatMap((slot, i) =>
        choose(slots.slice(i + 1), k - 1).map((rest) => [slot, ...rest])
      )

/**
 * For every upgrade, the build of finished artifacts that makes the most of it.
 * In the current build alone, a piece of another set has no worth until the
 * other pieces of its set are in place, and an off-set piece breaks the bonus
 * that another slot could complete.
 *
 * The other four slots are searched once per kind of upgrade: slot, set and
 * main stat. For each way to get set bonuses, single swaps improve a build with
 * the average artifact of the kind. It is a heuristic, so an upgrade may be
 * worth more than shown, but not less.
 */
export function refitBuilds(
  { nodes, minima, current, pool, upgrades, rules }: RefitInput,
  onProgress?: (done: number, total: number) => void
): RefitResult {
  // ---- The formula, on vectors of what it reads ----
  const keySet = new Set<string>()
  forEachNodes(
    nodes,
    (node) => {
      if (node.operation === 'read') keySet.add(node.path[1])
    },
    () => {}
  )
  const keys = [...keySet]
  const keyIndex = new Map(keys.map((key, i) => [key, i]))
  const isSet = keys.map((key) =>
    (allArtifactSetKeys as readonly string[]).includes(key)
  )
  const evaluate = compileTargets(nodes, keyIndex)
  const toVector = (stats: DynStat) => {
    const v = new Float64Array(keys.length)
    for (const [key, value] of Object.entries(stats)) {
      const i = keyIndex.get(key)
      if (i !== undefined) v[i] += value
    }
    return v
  }
  const toPiece = (art: ICachedArtifact): Piece => ({
    id: art.id,
    set: art.setKey,
    v: toVector(artToStats(art, false)),
  })
  const buffer = new Float64Array(keys.length)
  /** The objective, or how far the minima are missed. */
  function score(vectors: (Float64Array | undefined)[]) {
    buffer.fill(0)
    for (const v of vectors)
      if (v) for (let i = 0; i < v.length; i++) buffer[i] += v[i]
    const out = evaluate(buffer)
    let deficit = 0
    for (let i = 0; i < minima.length; i++)
      if (!(out[i + 1] >= minima[i]))
        deficit += (minima[i] - out[i + 1]) / Math.max(1, Math.abs(minima[i]))
    if (Number.isNaN(deficit)) return 2 * MISSED
    if (deficit > 0) return MISSED * (1 + deficit)
    return Number.isNaN(out[0]) ? 2 * MISSED : out[0]
  }
  function sumOf(build: Pieces) {
    const sum = new Float64Array(keys.length)
    for (const p of build) p?.v.forEach((x, i) => (sum[i] += x))
    return sum
  }
  const allowed = (sets: (string | undefined)[]) =>
    !rules ||
    setsAllowed(
      rules,
      sets.filter((set): set is string => !!set)
    )
  const scorePieces = (pieces: Pieces) =>
    allowed(pieces.map((p) => p?.set))
      ? score(pieces.map((p) => p?.v))
      : Number.NEGATIVE_INFINITY

  // ---- The artifacts ----
  const currentPieces: Pieces = allArtifactSlotKeys.map((slot) => {
    const art = current[slot]
    return art && toPiece(art)
  })
  const worn = new Set(currentPieces.map((p) => p?.id))
  const pieces = allArtifactSlotKeys.map((slot, i) => [
    // what is worn may stay, whatever the filters
    ...(currentPieces[i] ? [currentPieces[i]] : []),
    ...pool.filter((a) => a.slotKey === slot && !worn.has(a.id)).map(toPiece),
  ])
  const most = new Float64Array(keys.length)
  for (const list of pieces)
    for (let i = 0; i < keys.length; i++)
      most[i] += list.reduce((max, { v }) => Math.max(max, v[i]), 0)
  const directions = inputDirections(
    nodes,
    keys,
    new Float64Array(keys.length),
    // room for the upgrades, which may be better than all that is finished
    most.map((x, i) => (isSet[i] ? 5 : 2 * x + 1))
  )
  const statIndices = keys.flatMap((_, i) =>
    isSet[i] || directions[i] === 0 ? [] : [i]
  )
  /** Leaves out what another artifact of the slot can always stand in for. */
  const undominated = (list: Piece[]) =>
    list.filter(
      (a, ia) =>
        !list.some((b, ib) => {
          if (a === b || (b.set !== a.set && (rules || keyIndex.has(a.set))))
            return false
          let equal = true
          for (const i of statIndices) {
            const x = a.v[i]
            const y = b.v[i]
            if (x === y) continue
            equal = false
            if (directions[i] === 2 || (directions[i] === 1 ? y < x : y > x))
              return false
          }
          return !equal || ib < ia
        })
    )
  const lists = pieces.map(undominated)

  // ---- Which sets have a bonus ----
  const strongest: Pieces = lists.map((list) => {
    const sum = (p: Piece) =>
      statIndices.reduce(
        (total, i) => total + (most[i] ? p.v[i] / most[i] : 0),
        0
      )
    return list.length
      ? list.reduce((a, b) => (sum(b) > sum(a) ? b : a))
      : undefined
  })
  const bare = sumOf(strongest)
  keys.forEach((_, i) => {
    if (isSet[i]) bare[i] = 0
  })
  const sets2: string[] = []
  const sets4: string[] = []
  keys.forEach((set, i) => {
    if (!isSet[i]) return
    // each target by itself: a missed minimum must not hide a bonus
    const [v0, v2, v4] = [0, 2, 4].map((count) => {
      const v = bare.slice()
      v[i] = count
      return [...evaluate(v)]
    })
    const raises = (high: number[], low: number[]) =>
      high.some((x, k) => x > low[k] + Math.abs(low[k]) * LEAST_BONUS)
    if (raises(v2, v0)) sets2.push(set)
    if (raises(v4, v2)) sets4.push(set)
  })
  const withBonus = new Set([...sets2, ...sets4])

  // ---- Builds around a piece ----
  /**
   * The best build found for every way to get set bonuses, best first.
   * `slot` holds `piece`; without a slot all five are searched.
   */
  function searchAround(slot = -1, piece?: Piece): Pieces[] {
    const found = new Map<string, { pieces: Pieces; score: number }>()
    const open = SLOTS.filter((s) => s !== slot && lists[s].length)
    function improve(wanted: Record<number, string>) {
      const options = lists.map((list, s) =>
        wanted[s] ? list.filter((p) => p.set === wanted[s]) : list
      )
      if (open.some((s) => !options[s].length)) return
      const build: Pieces = SLOTS.map((s) =>
        s === slot ? piece : open.includes(s) ? options[s][0] : undefined
      )
      let best = scorePieces(build)
      for (let i = 0, idle = 0; idle < open.length; i++) {
        const s = open[i % open.length]
        let chosen = build[s]
        const before = chosen
        for (const option of options[s]) {
          if (option === before) continue
          build[s] = option
          const value = scorePieces(build)
          if (value > best) {
            best = value
            chosen = option
          }
        }
        build[s] = chosen
        idle = chosen === before ? idle + 1 : 0
      }
      if (best === Number.NEGATIVE_INFINITY) return
      const id = build.map((p) => p?.id).join()
      if (!found.has(id)) found.set(id, { pieces: build, score: best })
    }
    const has = (set: string) => (piece?.set === set ? 1 : 0)
    const want = (slots: number[], set: string) =>
      Object.fromEntries(slots.map((s) => [s, set]))
    improve({})
    for (const set of sets4)
      for (const slots of choose(open, 4 - has(set))) improve(want(slots, set))
    sets2.forEach((set, i) => {
      for (const slots of choose(open, 2 - has(set))) {
        improve(want(slots, set))
        const rest = open.filter((s) => !slots.includes(s))
        for (const other of sets2.slice(0, i))
          for (const more of choose(rest, 2 - has(other)))
            improve({ ...want(slots, set), ...want(more, other) })
      }
    })
    return [...found.values()]
      .sort((a, b) => b.score - a.score)
      .slice(0, MOST_COMPLEMENTS)
      .map(({ pieces }) => pieces)
  }

  // ---- The best build without upgrades ----
  const currentScore = score(currentPieces.map((p) => p?.v))
  let best = currentPieces
  let bestScore = currentScore
  const consider = (build: Pieces) => {
    const value = scorePieces(build)
    // not for a rounding difference: the current build needs no changes
    if (value > bestScore + Math.abs(bestScore) * 1e-9) {
      bestScore = value
      best = build
    }
  }
  if (lists.some((list) => list.length))
    searchAround().slice(0, 1).map(consider)

  // ---- Kinds of upgrades ----
  const nothing = Object.fromEntries(
    allArtifactSlotKeys.map((slot) => [slot, undefined])
  ) as Build
  const upgradeNodes = ({ art, reshape }: RefitUpgrade, build: Build) =>
    reshape
      ? dustReshape({ art, ...reshape, affixes: [...reshape.affixes] }, build)
      : levelUpArtifact(art, build)
  /** What the finished upgrade has on average. */
  function average(upgrade: RefitUpgrade): Piece {
    const v = new Float64Array(keys.length)
    for (const { p, n } of upgradeNodes(upgrade, nothing)) {
      const { base, subs, mu } = n.subDistr
      const stats = { ...base }
      subs.forEach((sub, i) => {
        stats[sub] = (stats[sub] ?? 0) + mu[i]
      })
      toVector(stats).forEach((x, i) => {
        v[i] += p * x
      })
    }
    return { id: upgrade.art.id, set: upgrade.art.setKey, v }
  }
  const averages = upgrades.map(average)
  const kinds = new Map<string, number[]>()
  upgrades.forEach(({ art }, i) => {
    // sets without a bonus are alike, but for the rules
    const set = rules || withBonus.has(art.setKey) ? art.setKey : ''
    const kind = [art.slotKey, set, art.mainStatKey].join()
    const members = kinds.get(kind)
    if (members) members.push(i)
    else kinds.set(kind, [i])
  })
  const complements = new Array<Pieces[]>(upgrades.length)
  let done = 0
  for (const members of kinds.values()) {
    onProgress?.(done++, kinds.size)
    const slot = allArtifactSlotKeys.indexOf(upgrades[members[0]].art.slotKey)
    const v = new Float64Array(keys.length)
    for (const i of members)
      averages[i].v.forEach((x, k) => {
        v[k] += x / members.length
      })
    const builds = searchAround(slot, { ...averages[members[0]], v })
    for (const i of members) complements[i] = builds
    // the search around an upgrade may come upon a better build without it
    for (const build of builds.slice(0, 10))
      for (const piece of lists[slot])
        consider(build.map((p, s) => (s === slot ? piece : p)))
  }

  // ---- The build for each upgrade ----
  const value = evaluate(sumOf(best))[0]
  const objective = makeObjective(nodes, [value, ...minima])
  const artifacts = new Map(
    [...pool, ...Object.values(current)].flatMap((a) => (a ? [[a.id, a]] : []))
  )
  function gain(upgrade: RefitUpgrade, build: Pieces) {
    const base = Object.fromEntries(
      allArtifactSlotKeys.map((slot, i) => [
        slot,
        artifacts.get(build[i]?.id ?? ''),
      ])
    ) as Build
    const rolls = deduplicate(
      objective,
      expandNodes(deduplicate(objective, upgradeNodes(upgrade, base)))
    )
    const { p, upAvg } = accumulateEvaluations(
      rolls.map(({ p, n }) => ({ p, n: evalMarkovNode(objective, n) }))
    )
    return p * upAvg
  }
  const homes = best === currentPieces ? [best] : [currentPieces, best]
  const bases = upgrades.map((upgrade, i) => {
    const slot = allArtifactSlotKeys.indexOf(upgrade.art.slotKey)
    const piece = averages[i]
    const place = (build: Pieces) =>
      build.map((p, s) => (s === slot ? piece : p))
    const highest = (builds: Pieces[]) => {
      let top: Pieces | undefined
      let topScore = Number.NEGATIVE_INFINITY
      for (const build of builds) {
        const value = scorePieces(build)
        if (value > topScore) {
          topScore = value
          top = build
        }
      }
      return top
    }
    const oneSwap = SLOTS.flatMap((s) =>
      s === slot
        ? []
        : lists[s].map((other) =>
            place(best.map((p, k) => (k === s ? other : p)))
          )
    )
    let chosen: Pieces | undefined
    let chosenGain = 0
    // from the fewest changes to the most
    for (const build of [
      ...homes.map((home) => highest([place(home)])),
      highest(oneSwap),
      highest(complements[i]?.map(place) ?? []),
    ]) {
      if (!build) continue
      const g = gain(upgrade, build)
      if (
        !chosen ||
        g > chosenGain * WORTH_CHANGING + Math.abs(value) * LEAST_GAIN
      ) {
        chosen = build
        chosenGain = g
      }
    }
    return chosen && toIds(chosen, slot)
  })
  return {
    current: evaluate(sumOf(currentPieces))[0],
    value,
    best: toIds(best),
    bases,
  }
}

const toIds = (build: Pieces, without = -1): BuildIds =>
  Object.fromEntries(
    build.flatMap((p, i) =>
      p && i !== without ? [[allArtifactSlotKeys[i], p.id]] : []
    )
  )
