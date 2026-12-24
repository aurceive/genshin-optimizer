/**
 * The rows that no other row beats. Row i is `data[i * d .. i * d + d - 1]`;
 * `directions[k]` says whether more (1) or less (-1) of column k is better, or
 * that rows with different values cannot be compared (2). Rows of different
 * `group` are not compared either. Of equal rows one is kept.
 *
 * Rows may be parts of a build that must not repeat an artifact set:
 * `exclusive.masks` holds the sets of each row as `words` 32-bit words. A row
 * then stands in for another one only in builds that add none of the sets it
 * has and the other lacks. A build that still takes `witnesses - 1` more sets
 * rules out at most that many rows whose extra sets are disjoint, so a row is
 * dropped once `witnesses` such rows beat it.
 */
export function paretoRows(options: {
  data: Float64Array
  size: number
  d: number
  directions: ArrayLike<number>
  group?: ArrayLike<number>
  exclusive?: { masks: Int32Array; words: number; witnesses: number }
  /** Compare each row with only this many strong ones; more rows are kept. */
  effort?: number
}): number[] {
  const { data, size, d, directions, group, exclusive, effort = 1e9 } = options
  const columns = Array.from({ length: d }, (_, k) => k)
  const equal = columns.filter((k) => directions[k] === 2)
  const ordered = columns.filter((k) => directions[k] !== 2)
  // a row that beats another scores at least as high
  const weight = new Float64Array(d)
  for (const k of ordered) {
    let lo = Number.POSITIVE_INFINITY
    let hi = Number.NEGATIVE_INFINITY
    for (let i = 0; i < size; i++) {
      const x = data[i * d + k]
      if (x < lo) lo = x
      if (x > hi) hi = x
    }
    weight[k] = directions[k] / (hi - lo || 1)
  }
  const score = new Float64Array(size)
  for (let i = 0; i < size; i++)
    for (const k of ordered) score[i] += weight[k] * data[i * d + k]
  const order = Array.from({ length: size }, (_, i) => i).sort(
    (a, b) => score[b] - score[a] || a - b
  )
  const words = exclusive?.words ?? 0
  const used = new Int32Array(words)
  const groups = new Map<string | number, number[]>()
  const result: number[] = []
  function beats(j: number, i: number): boolean {
    for (const k of ordered)
      if (
        !(directions[k] === 1
          ? data[j * d + k] >= data[i * d + k]
          : data[j * d + k] <= data[i * d + k])
      )
        return false
    return true
  }
  function beaten(i: number, list: number[]): boolean {
    let missing = exclusive?.witnesses ?? 1
    used.fill(0)
    const end = Math.min(list.length, effort)
    for (let t = 0; t < end; t++) {
      const j = list[t]
      if (!beats(j, i)) continue
      if (exclusive) {
        const { masks } = exclusive
        let extra = 0
        let clash = 0
        for (let w = 0; w < words; w++) {
          const more = masks[j * words + w] & ~masks[i * words + w]
          extra |= more
          clash |= more & used[w]
        }
        if (clash) continue
        for (let w = 0; w < words; w++)
          used[w] |= masks[j * words + w] & ~masks[i * words + w]
        // it has no set the other lacks, so it fits wherever the other does
        if (!extra) missing = 1
      }
      if (--missing > 0) continue
      // rows that beat many move forward: most rows are then settled at once
      if (t) {
        const s = t >> 1
        list[t] = list[s]
        list[s] = j
      }
      return true
    }
    return false
  }
  for (const i of order) {
    const key = equal.length
      ? `${group?.[i] ?? 0}|${equal.map((k) => data[i * d + k]).join()}`
      : (group?.[i] ?? 0)
    let list = groups.get(key)
    if (!list) {
      list = []
      groups.set(key, list)
    }
    if (beaten(i, list)) continue
    list.push(i)
    result.push(i)
  }
  return result
}
