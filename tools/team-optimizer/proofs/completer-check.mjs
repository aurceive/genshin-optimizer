// canComplete must agree with brute force over set-label completions.
// Run: node tools/team-optimizer/proofs/completer-check.mjs
import { load, makeCompleter, setsAllowed } from './lib.mjs'

for (const f of ['team77-mitya', 'team64-nefer']) {
  const ctx = load(new URL(`./data/${f}.exact.json`, import.meta.url))
  for (const m of ctx.members) {
    const can = makeCompleter(m, ctx.P.artifacts)
    const present = [
      ...new Set(m.domains.flat().map((id) => ctx.P.artifacts[id].set)),
    ]
    let seed = 3,
      bad = 0,
      tests = 0
    const rand = (k) => (
      (seed = (seed * 1103515245 + 12345) % 2147483648), seed % k
    )
    for (let t = 0; t < 3000; t++) {
      const r = rand(5)
      const prefix = Array.from(
        { length: 5 - r },
        () =>
          present[rand(Math.min(present.length, rand(2) ? 4 : present.length))]
      )
      const counts = new Map()
      for (const s of prefix) counts.set(s, (counts.get(s) ?? 0) + 1)
      // brute force: any completion over present sets
      let brute = false
      const rec = (acc) => {
        if (brute) return
        if (acc.length === 5) {
          if (setsAllowed(acc, m.setExclusion)) brute = true
          return
        }
        for (const s of present) rec([...acc, s])
      }
      if (r <= 2) rec(prefix)
      else continue
      tests++
      if (brute !== can(counts, r)) bad++
    }
    console.log(f, m.characterKey, { tests, bad })
    if (bad) process.exitCode = 1
  }
}
