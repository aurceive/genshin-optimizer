import type { OptNode } from '@genshin-optimizer/gi/wr'
import { analyzeMonotonicity } from './teamExactExport'

/**
 * Per input: 0 — no target depends on it, 1 — every target is nondecreasing,
 * -1 — every target is nonincreasing, 2 — unknown or mixed.
 */
export type InputDirections = Int8Array

/**
 * Combine the monotonicity of all targets (objective and constraints) over the
 * box of every possible input value into one direction per input.
 */
export function inputDirections(
  roots: readonly OptNode[],
  keys: readonly string[],
  lo: Float64Array,
  hi: Float64Array
): InputDirections {
  const index = new Map(keys.map((key, i) => [key, i]))
  const analysis = analyzeMonotonicity([...roots], (key) => {
    const i = index.get(key)
    if (i === undefined) throw new Error(`Unknown input ${key}`)
    return [lo[i], hi[i]]
  })
  const directions = new Int8Array(keys.length)
  for (const { signs } of analysis)
    for (const [key, sign] of signs) {
      const i = index.get(key)!
      const previous = directions[i]
      directions[i] = previous === 0 || previous === sign ? sign : 2
    }
  return directions
}

/**
 * Sound k-dominance under a shared inventory.
 *
 * Candidate B dominates A (of the same variable and group) when moving
 * from A's contribution to B's cannot decrease any target: B is at least A on
 * nondecreasing inputs, at most A on nonincreasing ones and equal on unknown
 * ones. Groups must make swaps preserve every set rule outside the targets:
 * the same set, or any set for a member without set rules (set counts read by
 * the targets are then compared as inputs). If A has `required` kept dominators, where `required` exceeds the
 * number of other variables that can take items of this slot, then in any
 * valid team using A some dominator is free; swapping it in keeps item
 * uniqueness, set counts and filters, and does not decrease the objective or
 * any constraint. Hence removing A keeps at least one optimal team (ties may
 * be lost). Candidates are processed strongest first and only kept candidates
 * count as dominators, so every removed candidate keeps its witnesses.
 *
 * The directions must hold on a box containing every reachable input value.
 */
export function dominanceKept(options: {
  candidates: readonly string[]
  vector: (id: string) => Float64Array
  group: (id: string) => string
  directions: InputDirections
  required: number
}): Set<string> {
  const { candidates, vector, group, directions, required } = options
  const relevant: number[] = []
  directions.forEach((direction, k) => {
    if (direction !== 0) relevant.push(k)
  })
  const score = (values: Float64Array) =>
    relevant.reduce(
      (sum, k) => sum + (directions[k] === 2 ? 0 : directions[k] * values[k]),
      0
    )
  const dominates = (b: Float64Array, a: Float64Array) =>
    relevant.every((k) =>
      directions[k] === 1
        ? b[k] >= a[k]
        : directions[k] === -1
          ? b[k] <= a[k]
          : b[k] === a[k]
    )
  const byGroup = new Map<string, string[]>()
  for (const id of candidates) {
    const key = group(id)
    const list = byGroup.get(key) ?? []
    list.push(id)
    byGroup.set(key, list)
  }
  const kept = new Set<string>()
  for (const ids of byGroup.values()) {
    // a dominator scores at least as high, so it is processed no later
    const ordered = ids
      .map((id) => ({ id, values: vector(id) }))
      .map((entry) => ({ ...entry, score: score(entry.values) }))
      .sort((a, b) => b.score - a.score || (a.id < b.id ? -1 : 1))
    const keptHere: Float64Array[] = []
    for (const { id, values } of ordered) {
      let witnesses = 0
      for (const other of keptHere)
        if (dominates(other, values) && ++witnesses >= required) break
      if (witnesses >= required) continue
      kept.add(id)
      keptHere.push(values)
    }
  }
  return kept
}
