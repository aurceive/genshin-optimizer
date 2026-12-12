import type { OptNode } from '@genshin-optimizer/gi/wr'

/**
 * Interval extension of folded WR target formulas.
 *
 * Given, for every compiled input, an interval that contains its value, the
 * returned function produces for every root an interval that contains the
 * root's value at every point of the input box (up to floating-point rounding,
 * which callers absorb with a relative tolerance). Rules:
 * - `add`, `mul`, `min`, `max` use the standard interval operations;
 * - `threshold(a, b, pass, fail)` returns one branch when the comparison is
 *   decided on the whole box and the hull of both branches otherwise;
 * - `res` is continuous and nonincreasing, so its interval is `[res(hi), res(lo)]`;
 * - `a / (a + b)` is monotone when `a >= 0` and `b > 0`; otherwise unbounded.
 * A `NaN` anywhere yields `NaN` bounds, which every caller treats as unknown.
 */
export function compileIntervalTargets(
  roots: readonly OptNode[],
  keyIndex: ReadonlyMap<string, number>
): (lo: Float64Array, hi: Float64Array) => Float64Array {
  const names = new Map<OptNode, [string, string]>()
  let body = ''
  let i = 0
  function emit(lo: string, hi: string): [string, string] {
    const name = `${i++}`
    body += `const l${name}=${lo},h${name}=${hi};\n`
    return [`l${name}`, `h${name}`]
  }
  function visit(n: OptNode): [string, string] {
    const cached = names.get(n)
    if (cached) return cached
    let result: [string, string]
    switch (n.operation) {
      case 'const':
        result = [`(${n.value})`, `(${n.value})`]
        break
      case 'read': {
        if (n.path[0] !== 'dyn') throw new Error(`Unfolded read ${n.path}`)
        const index = keyIndex.get(n.path[1])
        if (index === undefined) throw new Error(`Unknown input ${n.path[1]}`)
        result = [`lo[${index}]`, `hi[${index}]`]
        break
      }
      case 'add': {
        const ops = n.operands.map(visit)
        result = emit(
          ops.map(([l]) => l).join('+'),
          ops.map(([, h]) => h).join('+')
        )
        break
      }
      case 'mul': {
        const ops = n.operands.map(visit)
        result = ops[0]
        for (const [l, h] of ops.slice(1)) {
          const [a, b] = result
          const p = `${a}*${l},${a}*${h},${b}*${l},${b}*${h}`
          result = emit(`Math.min(${p})`, `Math.max(${p})`)
        }
        break
      }
      case 'min':
      case 'max': {
        const ops = n.operands.map(visit)
        result = emit(
          `Math.${n.operation}(${ops.map(([l]) => l).join(',')})`,
          `Math.${n.operation}(${ops.map(([, h]) => h).join(',')})`
        )
        break
      }
      case 'threshold': {
        const [[al, ah], [bl, bh], [pl, ph], [fl, fh]] = n.operands.map(visit)
        // value >= threshold ? pass : fail; NaN comparisons fall to the hull
        result = emit(
          `(${al}>=${bh})?${pl}:(${ah}<${bl})?${fl}:Math.min(${pl},${fl})`,
          `(${al}>=${bh})?${ph}:(${ah}<${bl})?${fh}:Math.max(${ph},${fh})`
        )
        break
      }
      case 'res': {
        const [l, h] = visit(n.operands[0])
        result = emit(`res(${h})`, `res(${l})`)
        break
      }
      case 'sum_frac': {
        const [[al, ah], [bl, bh]] = n.operands.map(visit)
        // monotone in either operand while the denominator is positive
        const ok = `(${al}+${bl}>0)`
        const corners = [al, ah]
          .flatMap((a) => [bl, bh].map((b) => `${a}/(${a}+${b})`))
          .join()
        result = emit(
          `${ok}?Math.min(${corners}):-Infinity`,
          `${ok}?Math.max(${corners}):Infinity`
        )
        break
      }
      default:
        throw new Error(`Unsupported op ${(n as OptNode).operation}`)
    }
    names.set(n, result)
    return result
  }
  const outputs = roots.map(visit)
  const source = `function res(r){if(r<0)return 1-r/2;else if(r>=0.75)return 1/(r*4+1);return 1-r}
return function(lo,hi){
${body}const out=new Float64Array(${roots.length * 2});
${outputs.map(([l, h], k) => `out[${2 * k}]=${l};out[${2 * k + 1}]=${h};`).join('\n')}
return out}`
  return new Function(source)() as (
    lo: Float64Array,
    hi: Float64Array
  ) => Float64Array
}

/** Length of the functions that generated code is cut into. */
const PART_LINES = 50

/**
 * Engines do not optimize very long functions, so generated code is cut into
 * parts. They find the values of earlier ones in the array `all`.
 */
function cut(lines: readonly string[]): string[] {
  const parts: string[] = []
  for (let from = 0; from < lines.length; from += PART_LINES) {
    const text = lines.slice(from, from + PART_LINES).join('\n')
    const own = new Set(
      [...text.matchAll(/^const v(\d+)=/gm)].map(([, v]) => v)
    )
    const used = new Set([...text.matchAll(/\bv(\d+)\b/g)].map(([, v]) => v))
    const loads = [...used]
      .filter((v) => !own.has(v))
      .map((v) => `const v${v}=all[${v}];`)
    parts.push(`${loads.join('')}\n${text}`)
  }
  return parts
}

/**
 * Affine enclosure of folded targets over a box (affine arithmetic). Every
 * node is kept as `c + sum_k b_k (x_k - m_k) ± r`, where `m` is the box centre
 * and k ranges over the `linearized` inputs; other inputs (e.g. set counts)
 * enter as interval error. On the box each node's value lies within its form,
 * so the affine function `K + sum_k w_k x_k` returned per root (layout
 * `out[r * (n + 1)]` = K, `out[r * (n + 1) + 1 + k]` = w_k, n = inputCount) is
 * an upper bound of the root at every point of the box. Unlike a box bound it
 * sees how a candidate's stats combine: products are linearized around the
 * centre with the product of radii as error. `min`/`max`/`threshold` decided on
 * the box keep the active operand's form. An undecided `min`/`max` is written
 * with `relu(z) = max(z, 0)` of the difference of its operands. `relu`, the
 * convex piece of `res` and `a / (a + b)` with a constant b use their Chebyshev
 * (min-max) linear approximation. Undecided thresholds, `res` across pieces and
 * other fractions fall back to their interval (no linear part). Non-finite
 * results mean the bound is unusable.
 *
 * With `logarithmic` the output has as many forms again, with
 * `root <= exp(K + sum_k w_k x_k)`. Damage is a product of many sums, whose
 * linearization is poor on a wide box, while logarithms of factors just add up:
 * - `u <= u0 * exp((u - u0) / u0)` turns a linear bound into such a form; it
 *   is tight where `u = u0`, which is the `point` given or the centre;
 * - `exp(a) + exp(b) = exp(b + log(1 + exp(a - b)))`, and the convex
 *   `log(1 + exp(z))` lies below its chord over the range of `a - b`, which is
 *   narrow when both terms depend on the same factors.
 */
export function compileAffineTargets(
  roots: readonly OptNode[],
  keyIndex: ReadonlyMap<string, number>,
  linearized: ReadonlySet<number>,
  logarithmic = false
): (lo: Float64Array, hi: Float64Array, point?: Float64Array) => Float64Array {
  /** `node <= exp(c + sum_k b_k (x_k - m_k))` on the box */
  type LogForm = { c: string; b: Map<number, string> }
  type Form = {
    /** interval of the node on the box */
    l: string
    h: string
    /** centre value, slopes per linearized input, error radius */
    c: string
    b: Map<number, string>
    r: string
  }
  const cache = new Map<OptNode, Form>()
  const expressions: string[] = []
  const named = new Map<string, string>()
  function name(expression: string): string {
    if (/^[\w.[\]()-]+$/.test(expression) && !expression.includes('-', 1))
      return expression
    let id = named.get(expression)
    if (!id) {
      id = `v${expressions.length}`
      expressions.push(expression)
      named.set(expression, id)
    }
    return id
  }
  const radius = (form: Form) =>
    name(
      [...form.b]
        .map(([k, b]) => `Math.abs(${b})*rad[${k}]`)
        .concat(form.r)
        .join('+')
    )
  /** The interval as a form without linear part. */
  const flat = (l: string, h: string): Form => ({
    l,
    h,
    c: name(`(${l}+${h})/2`),
    b: new Map(),
    r: name(`(${h}-${l})/2`),
  })
  /** Choose among forms at run time; `which` evaluates to an index or -1. */
  function choose(which: string, forms: Form[], fallback: Form): Form {
    const w = name(which)
    const pick = (get: (form: Form) => string | undefined, dflt: string) =>
      name(
        forms.reduceRight(
          (rest, form, j) => `(${w}===${j})?${get(form) ?? dflt}:${rest}`,
          get(fallback) ?? dflt
        )
      )
    const keys = new Set(forms.flatMap((form) => [...form.b.keys()]))
    return {
      l: fallback.l,
      h: fallback.h,
      c: pick((form) => form.c, '0'),
      b: new Map([...keys].map((k) => [k, pick((form) => form.b.get(k), '0')])),
      r: pick((form) => form.r, '0'),
    }
  }
  function visit(n: OptNode): Form {
    const cached = cache.get(n)
    if (cached) return cached
    let result: Form
    switch (n.operation) {
      case 'const':
        result = {
          l: `(${n.value})`,
          h: `(${n.value})`,
          c: `(${n.value})`,
          b: new Map(),
          r: '0',
        }
        break
      case 'read': {
        if (n.path[0] !== 'dyn') throw new Error(`Unfolded read ${n.path}`)
        const k = keyIndex.get(n.path[1])
        if (k === undefined) throw new Error(`Unknown input ${n.path[1]}`)
        result = linearized.has(k)
          ? {
              l: `lo[${k}]`,
              h: `hi[${k}]`,
              c: `mid[${k}]`,
              b: new Map([[k, '1']]),
              r: '0',
            }
          : flat(`lo[${k}]`, `hi[${k}]`)
        break
      }
      case 'add': {
        const ops = n.operands.map(visit)
        const keys = new Set(ops.flatMap((op) => [...op.b.keys()]))
        result = {
          l: name(ops.map((op) => op.l).join('+')),
          h: name(ops.map((op) => op.h).join('+')),
          c: name(ops.map((op) => op.c).join('+')),
          b: new Map(
            [...keys].map((k) => [
              k,
              name(
                ops
                  .flatMap((op) => (op.b.has(k) ? [op.b.get(k)!] : []))
                  .join('+')
              ),
            ])
          ),
          r: name(ops.map((op) => op.r).join('+')),
        }
        break
      }
      case 'mul': {
        const ops = n.operands.map(visit)
        result = ops[0]
        for (const y of ops.slice(1)) {
          const x = result
          const p = `${x.l}*${y.l},${x.l}*${y.h},${x.h}*${y.l},${x.h}*${y.h}`
          const keys = new Set([...x.b.keys(), ...y.b.keys()])
          result = {
            l: name(`Math.min(${p})`),
            h: name(`Math.max(${p})`),
            c: name(`${x.c}*${y.c}`),
            b: new Map(
              [...keys].map((k) => {
                const terms: string[] = []
                if (y.b.has(k)) terms.push(`${x.c}*${y.b.get(k)}`)
                if (x.b.has(k)) terms.push(`${y.c}*${x.b.get(k)}`)
                return [k, name(terms.join('+'))]
              })
            ),
            r: name(
              `Math.abs(${x.c})*${y.r}+Math.abs(${y.c})*${x.r}+${radius(x)}*${radius(y)}`
            ),
          }
        }
        break
      }
      case 'min':
      case 'max': {
        const ops = n.operands.map(visit)
        const fn = n.operation
        const l = name(`Math.${fn}(${ops.map((op) => op.l).join(',')})`)
        const h = name(`Math.${fn}(${ops.map((op) => op.h).join(',')})`)
        // operand j is decided when it is below (above) all others everywhere
        const decided = ops.map(
          (op, j) =>
            ops
              .filter((_, t) => t !== j)
              .map((other) =>
                fn === 'min' ? `${op.h}<=${other.l}` : `${op.l}>=${other.h}`
              )
              .join('&&') || 'true'
        )
        // operand by operand: min(x, y) = x - relu(x - y), max = y + relu(x - y)
        const relaxed = ops.reduce((x, y) => {
          const keys = [...new Set([...x.b.keys(), ...y.b.keys()])]
          const z = {
            c: name(`${x.c}-(${y.c})`),
            b: new Map(
              keys.map((k) => [
                k,
                name(`${x.b.get(k) ?? '0'}-(${y.b.get(k) ?? '0'})`),
              ])
            ),
            r: name(`${x.r}+${y.r}`),
          }
          const spread = radius({ ...z, l: '', h: '' })
          const zl = name(`Math.max(${x.l}-(${y.h}),${z.c}-${spread})`)
          const zh = name(`Math.min(${x.h}-(${y.l}),${z.c}+${spread})`)
          const slope = name(`(${zl}>=0)?1:(${zh}<=0)?0:${zh}/(${zh}-(${zl}))`)
          // relu lies between slope * z and slope * z + 2 * half
          const half = name(`(${zl}<0&&${zh}>0)?-${slope}*(${zl})/2:0`)
          const [base, sign] = fn === 'min' ? [x, '-'] : [y, '+']
          const other = fn === 'min' ? y : x
          // x - slope * (x - y): both operands keep a share of their error
          const share = name(`1-${slope}`)
          return {
            l: name(`Math.${fn}(${x.l},${y.l})`),
            h: name(`Math.${fn}(${x.h},${y.h})`),
            c: name(`${base.c}${sign}(${slope}*${z.c}+${half})`),
            b: new Map(
              keys.map((k) => [
                k,
                name(`${base.b.get(k) ?? '0'}${sign}${slope}*${z.b.get(k)}`),
              ])
            ),
            r: name(`${share}*${base.r}+${slope}*${other.r}+${half}`),
          }
        })
        result = choose(
          decided.reduceRight(
            (rest, cond, j) => `(${cond})?${j}:${rest}`,
            `(Math.abs(${relaxed.c})+${relaxed.r}<Infinity)?${ops.length}:-1`
          ),
          [...ops, relaxed],
          flat(l, h)
        )
        break
      }
      case 'threshold': {
        const [a, t, pass, fail] = n.operands.map(visit)
        const pick = (p: string, f: string, both: string) =>
          `(${a.l}>=${t.h})?${p}:(${a.h}<${t.l})?${f}:${both}`
        const l = name(pick(pass.l, fail.l, `Math.min(${pass.l},${fail.l})`))
        const h = name(pick(pass.h, fail.h, `Math.max(${pass.h},${fail.h})`))
        result = choose(pick('0', '1', '-1'), [pass, fail], flat(l, h))
        break
      }
      case 'res': {
        const u = visit(n.operands[0])
        const l = name(`res(${u.h})`)
        const h = name(`res(${u.l})`)
        // linear map alpha * u + zeta ± delta of the piece holding [u.l, u.h]
        const piece = name(
          `(${u.h}<0)?0:(${u.l}>=0&&${u.h}<0.75)?1:(${u.l}>=0.75)?2:-1`
        )
        const alpha = name(
          `${piece}===0?-0.5:${piece}===1?-1:${piece}===2?chebSlope(${u.l},${u.h}):NaN`
        )
        const zeta = name(
          `${piece}===0?1:${piece}===1?1:${piece}===2?chebOffset(${u.l},${u.h},${alpha}):NaN`
        )
        const delta = name(`${piece}===2?chebError(${u.l},${u.h},${alpha}):0`)
        const linear: Form = {
          l,
          h,
          c: name(`${alpha}*${u.c}+${zeta}`),
          b: new Map([...u.b].map(([k, b]) => [k, name(`${alpha}*${b}`)])),
          r: name(`Math.abs(${alpha})*${u.r}+${delta}`),
        }
        result = choose(`${piece}>=0?0:-1`, [linear], flat(l, h))
        break
      }
      case 'sum_frac': {
        const [a, b] = n.operands.map(visit)
        // monotone in either operand while the denominator is positive
        const ok = `(${a.l}+${b.l}>0)`
        const corners = [a.l, a.h]
          .flatMap((x) => [b.l, b.h].map((y) => `${x}/(${x}+${y})`))
          .join()
        const l = name(`${ok}?Math.min(${corners}):-Infinity`)
        const h = name(`${ok}?Math.max(${corners}):Infinity`)
        // Concave in a, or convex if b is negative: between the chord and the
        // tangent parallel to it.
        const alpha = name(`${b.l}/((${a.l}+${b.l})*(${a.h}+${b.l}))`)
        const touch = name(`Math.sqrt((${a.l}+${b.l})*(${a.h}+${b.l}))-${b.l}`)
        const chord = name(`${a.l}/(${a.l}+${b.l})-${alpha}*${a.l}`)
        const half = name(
          `(${touch}/(${touch}+${b.l})-${alpha}*${touch}-${chord})/2`
        )
        const linear: Form = {
          l,
          h,
          c: name(`${alpha}*${a.c}+${chord}+${half}`),
          b: new Map([...a.b].map(([k, w]) => [k, name(`${alpha}*${w}`)])),
          r: name(`Math.abs(${alpha})*${a.r}+Math.abs(${half})`),
        }
        result = choose(`(${ok}&&${b.l}===${b.h})?0:-1`, [linear], flat(l, h))
        break
      }
      default:
        throw new Error(`Unsupported op ${(n as OptNode).operation}`)
    }
    cache.set(n, result)
    return result
  }
  const logCache = new Map<OptNode, LogForm>()
  const atPoint = ({ c, b }: LogForm) =>
    name([c, ...[...b].map(([k, w]) => `${w}*at[${k}]`)].join('+'))
  const keysOf = (...forms: LogForm[]) => [
    ...new Set(forms.flatMap(({ b }) => [...b.keys()])),
  ]
  /** Of several valid forms the one that is least at the point. */
  function least(forms: LogForm[]): LogForm {
    return forms.reduce((x, y) => {
      const w = name(`(${atPoint(x)}<=${atPoint(y)})`)
      return {
        c: name(`${w}?${x.c}:${y.c}`),
        b: new Map(
          keysOf(x, y).map((k) => [
            k,
            name(`${w}?${x.b.get(k) ?? '0'}:${y.b.get(k) ?? '0'}`),
          ])
        ),
      }
    })
  }
  /** `slope * x + (1 - slope) * y + offset`, for a slope within 0 and 1 */
  const mix = (
    x: LogForm,
    y: LogForm,
    slope: string,
    offset: string
  ): LogForm => ({
    c: name(`${slope}*${x.c}+(1-${slope})*${y.c}+${offset}`),
    b: new Map(
      keysOf(x, y).map((k) => [
        k,
        name(`${slope}*${x.b.get(k) ?? '0'}+(1-${slope})*${y.b.get(k) ?? '0'}`),
      ])
    ),
  })
  /** Range of `x - y` on the box. */
  function difference(x: LogForm, y: LogForm) {
    const z = name(`${x.c}-(${y.c})`)
    const r = name(
      keysOf(x, y)
        .map(
          (k) =>
            `Math.abs(${x.b.get(k) ?? '0'}-(${y.b.get(k) ?? '0'}))*rad[${k}]`
        )
        .join('+') || '0'
    )
    return [name(`${z}-${r}`), name(`${z}+${r}`)]
  }
  /** Below the chord of a convex function of `x - y`, above `y`. */
  function chord(x: LogForm, y: LogForm, f: string): LogForm {
    const [zl, zh] = difference(x, y)
    const slope = name(
      `(${zh}-(${zl})>1e-9)?Math.min(1,Math.max(0,(${f}(${zh})-${f}(${zl}))/(${zh}-(${zl})))):0.5`
    )
    const offset = name(
      `Math.max(${f}(${zl})-${slope}*${zl},${f}(${zh})-${slope}*${zh})`
    )
    return mix(x, y, slope, offset)
  }
  function visitLog(n: OptNode): LogForm {
    const cached = logCache.get(n)
    if (cached) return cached
    const form = visit(n)
    const flatLog: LogForm = { c: name(`logOf(${form.h})`), b: new Map() }
    // u0 is the linear bound at the given point
    const shift = name(
      [...form.b].map(([k, b]) => `${b}*at[${k}]`).join('+') || '0'
    )
    const at = name(`${form.c}+${form.r}+${shift}`)
    const usable = name(`(${at}>1e-300&&${at}<1e300)`)
    const tangent: LogForm = {
      c: name(`${usable}?Math.log(${at})-${shift}/${at}:${flatLog.c}`),
      b: new Map(
        [...form.b].map(([k, b]) => [k, name(`${usable}?${b}/${at}:0`)])
      ),
    }
    const candidates = form.b.size ? [tangent, flatLog] : [flatLog]
    const ops = n.operands as OptNode[]
    switch (n.operation) {
      case 'add':
        candidates.push(
          ops.map(visitLog).reduce((x, y) => chord(x, y, 'softplus'))
        )
        break
      case 'mul': {
        const logs = ops.map(visitLog)
        // a product of bounds bounds the product if no factor is negative
        const ok = name(ops.map((op) => `${visit(op).l}>=0`).join('&&'))
        candidates.push({
          c: name(`${ok}?${logs.map(({ c }) => c).join('+')}:${flatLog.c}`),
          b: new Map(
            keysOf(...logs).map((k) => [
              k,
              name(
                `${ok}?${logs.flatMap(({ b }) => b.get(k) ?? []).join('+')}:0`
              ),
            ])
          ),
        })
        break
      }
      case 'max':
        candidates.push(ops.map(visitLog).reduce((x, y) => chord(x, y, 'relu')))
        break
      case 'min':
        candidates.push(
          ops.map(visitLog).reduce((x, y) => {
            const [zl, zh] = difference(x, y)
            // the more x can exceed y, the more weight y gets
            const slope = name(
              `(${zl}>=0)?0:(${zh}<=0)?1:-(${zl})/(${zh}-(${zl}))`
            )
            return mix(x, y, slope, '0')
          })
        )
        break
      case 'threshold': {
        const [a, t] = [visit(ops[0]), visit(ops[1])]
        const [pass, fail] = [visitLog(ops[2]), visitLog(ops[3])]
        const both = chord(pass, fail, 'relu')
        const which = name(`(${a.l}>=${t.h})?0:(${a.h}<${t.l})?1:2`)
        const pick = (get: (form: LogForm) => string) =>
          name(
            `${which}===0?${get(pass)}:${which}===1?${get(fail)}:${get(both)}`
          )
        candidates.push({
          c: pick(({ c }) => c),
          b: new Map(
            keysOf(pass, fail).map((k) => [k, pick(({ b }) => b.get(k) ?? '0')])
          ),
        })
        break
      }
    }
    const result = least(candidates)
    logCache.set(n, result)
    return result
  }
  const forms = roots.map(visit)
  const logForms = logarithmic ? roots.map(visitLog) : []
  const n = keyIndex.size
  const results = [
    ...forms,
    ...logForms.map((form) => ({ ...form, r: '0' })),
  ].flatMap((form, r) => {
    const base = r * (n + 1)
    const shift = [...form.b].map(([k, b]) => `-${b}*mid[${k}]`).join('')
    return [
      `out[${base}]=${form.c}+${form.r}${shift};`,
      ...[...form.b].map(([k, b]) => `out[${base + 1 + k}]=${b};`),
    ]
  })
  // What depends on no linearized input is computed only when others change.
  const steady: boolean[] = []
  expressions.forEach((expression) => {
    steady.push(
      !/\b(mid|rad|at)\[/.test(expression) &&
        [...expression.matchAll(/\b(?:lo|hi)\[(\d+)\]/g)].every(
          ([, k]) => !linearized.has(+k)
        ) &&
        [...expression.matchAll(/\bv(\d+)\b/g)].every(([, v]) => steady[+v])
    )
  })
  const others = [...keyIndex.values()].filter((k) => !linearized.has(k))
  const line = (v: number) => `const v${v}=all[${v}]=${expressions[v]};`
  const indices = expressions.map((_, v) => v)
  const steadyParts = cut(indices.filter((v) => steady[v]).map(line))
  const parts = cut([
    ...indices.filter((v) => !steady[v]).map(line),
    ...results,
  ])
  const functions = (name: string, list: string[]) =>
    list.map((text, i) => `function ${name}${i}(){\n${text}}`).join('\n')
  const calls = (name: string, list: string[]) =>
    list.map((_, i) => `${name}${i}();`).join('')
  const source = `function res(r){if(r<0)return 1-r/2;else if(r>=0.75)return 1/(r*4+1);return 1-r}
// Chebyshev approximation of the convex f(u) = 1/(4u+1) on [l, h], l >= 0.75
function chebSlope(l,h){return h>l?(res(h)-res(l))/(h-l):-4/((4*l+1)**2)}
function chebTouch(alpha){return (Math.sqrt(-4/alpha)-1)/4}
function chebOffset(l,h,alpha){const u=chebTouch(alpha);const top=res(l)-alpha*l,bottom=res(u)-alpha*u;return (top+bottom)/2}
function chebError(l,h,alpha){const u=chebTouch(alpha);const top=res(l)-alpha*l,bottom=res(u)-alpha*u;return Math.abs(top-bottom)/2}
// exp(-1000) is as good a bound as any for what cannot be positive
function logOf(h){return h>0?Math.max(-1000,Math.log(h)):-1000}
function relu(z){return z>0?z:0}
function softplus(z){return z>0?z+Math.log1p(Math.exp(-z)):Math.log1p(Math.exp(z))}
const mid=new Float64Array(${n}),rad=new Float64Array(${n}),at=new Float64Array(${n});
const all=new Float64Array(${expressions.length});
let lo,hi,out;
const seen=new Float64Array(${2 * others.length}).fill(NaN);
${functions('steady', steadyParts)}
${functions('part', parts)}
return function(low,high,point){
lo=low;hi=high;out=new Float64Array(${(forms.length + logForms.length) * (n + 1)});
for(let k=0;k<${n};k++){mid[k]=(lo[k]+hi[k])/2;rad[k]=(hi[k]-lo[k])/2;at[k]=point?point[k]-mid[k]:0}
let same=true;
${others.map((k, i) => `if(seen[${2 * i}]!==lo[${k}]||seen[${2 * i + 1}]!==hi[${k}]){same=false;seen[${2 * i}]=lo[${k}];seen[${2 * i + 1}]=hi[${k}]}`).join('\n')}
if(!same){${calls('steady', steadyParts)}}
${calls('part', parts)}
return out}`
  return new Function(source)() as (
    lo: Float64Array,
    hi: Float64Array,
    point?: Float64Array
  ) => Float64Array
}

/** Relative tolerance of numeric pruning; results are exact up to it. */
export const BOUND_TOLERANCE = 1e-9

/**
 * Numeric propagation for region search. Each variable's candidates add a
 * dense vector to the compiled inputs; inputs of different variables simply
 * add up. Relaxing item uniqueness, the inputs of any completion of a region
 * lie in the box of per-variable minima and maxima, so interval evaluation of
 * the targets over that box bounds every completion.
 *
 * A candidate is removed when, with its variable fixed to it, either the
 * objective cannot exceed the incumbent by more than the relative tolerance or
 * some constraint cannot reach its minimum within the tolerance.
 */
export function createRegionBound(options: {
  /** Output 0 is the objective, output k + 1 the k-th constraint. */
  intervals: (lo: Float64Array, hi: Float64Array) => Float64Array
  inputCount: number
  /** Dense input contribution of each candidate of each variable. */
  contribution: (variable: number, id: string) => Float64Array
  /**
   * The inputs that candidates of a variable contribute to; every other entry
   * of their contributions is zero. Defaults to all inputs.
   */
  contributes?: (variable: number) => readonly number[]
  minima: readonly number[]
  /**
   * Optional enclosure of every input over valid teams (e.g. member
   * envelopes); it is widened by the tolerance and intersected with each box.
   */
  envelope?: { lo: Float64Array; hi: Float64Array }
  /**
   * Optional affine upper bounds of the targets over a box
   * (`compileAffineTargets`) in the `linearized` inputs. They see how stats
   * are combined within each candidate instead of maximizing every stat
   * independently; the smaller of both bounds is used.
   */
  affine?: (lo: Float64Array, hi: Float64Array) => Float64Array
  linearized?: readonly number[]
}) {
  const { intervals, inputCount, contribution, minima } = options
  const linearized = options.affine ? (options.linearized ?? []) : []
  const allInputs = Array.from({ length: inputCount }, (_, k) => k)
  const contributes = options.contributes ?? (() => allInputs)
  const isLinearized = new Set(linearized)
  const linearizedOf = new Map<number, readonly number[]>()
  /** The linearized inputs that variable i contributes to. */
  function linearOf(i: number): readonly number[] {
    let inputs = linearizedOf.get(i)
    if (!inputs) {
      inputs = contributes(i).filter((k) => isLinearized.has(k))
      linearizedOf.set(i, inputs)
    }
    return inputs
  }
  const targetCount = 1 + minima.length
  const widen = (x: number) => BOUND_TOLERANCE * Math.max(1, Math.abs(x))
  const envelopeLo = options.envelope?.lo.map((x) => x - widen(x))
  const envelopeHi = options.envelope?.hi.map((x) => x + widen(x))
  /** Intersect a box with the envelope in place; false when it is empty. */
  function clamp(lo: Float64Array, hi: Float64Array): boolean {
    if (!envelopeLo || !envelopeHi) return true
    for (let k = 0; k < inputCount; k++) {
      if (envelopeLo[k] > lo[k]) lo[k] = envelopeLo[k]
      if (envelopeHi[k] < hi[k]) hi[k] = envelopeHi[k]
      if (lo[k] > hi[k]) return false
    }
    return true
  }
  const constraintFloor = minima.map(
    (minimum) => minimum - BOUND_TOLERANCE * Math.max(1, Math.abs(minimum))
  )
  /** Upper bounds of all targets: interval bound, tightened by `linear`. */
  function uppers(out: Float64Array, linear?: Float64Array): Float64Array {
    const result = new Float64Array(targetCount)
    for (let r = 0; r < targetCount; r++) {
      const value = out[2 * r + 1]
      result[r] = linear && linear[r] < value ? linear[r] : value
    }
    return result
  }
  function prunes(
    upper: Float64Array | undefined,
    incumbent: number | undefined
  ): boolean {
    // comparisons with NaN are false, so unknown bounds never prune
    if (!upper) return true
    if (
      incumbent !== undefined &&
      upper[0] <= incumbent + BOUND_TOLERANCE * Math.abs(incumbent)
    )
      return true
    return constraintFloor.some((floor, k) => upper[k + 1] < floor)
  }
  /**
   * Linear upper bounds L_r(x) = K_r + sum_k w_rk x_k of every target on the
   * (clamped) region box, with per-variable candidate scores. Targets whose
   * affine form is not finite get no linear bound (+Infinity).
   */
  function linearModel(
    b: ReturnType<typeof box>,
    domains: readonly (readonly string[])[]
  ) {
    if (!options.affine || !linearized.length) return undefined
    const forms = options.affine(b.totalLo, b.totalHi)
    const weights: Float64Array[] = []
    const constants = new Float64Array(targetCount)
    for (let r = 0; r < targetCount; r++) {
      const base = r * (inputCount + 1)
      const w = forms.subarray(base + 1, base + 1 + inputCount)
      const valid =
        Number.isFinite(forms[base]) &&
        linearized.every((k) => Number.isFinite(w[k]))
      constants[r] = valid ? forms[base] : Number.POSITIVE_INFINITY
      weights.push(valid ? w : new Float64Array(inputCount))
    }
    const scores = domains.map((domain, i) => {
      const inputs = linearOf(i)
      return domain.map((id) => {
        const values = contribution(i, id)
        const score = new Float64Array(targetCount)
        for (let r = 0; r < targetCount; r++) {
          const w = weights[r]
          let total = 0
          for (const k of inputs) total += w[k] * values[k]
          score[r] = total
        }
        return score
      })
    })
    const best = scores.map((list) => {
      const top = new Float64Array(targetCount).fill(Number.NEGATIVE_INFINITY)
      for (const score of list)
        for (let r = 0; r < targetCount; r++)
          if (score[r] > top[r]) top[r] = score[r]
      return top
    })
    const total = constants.slice()
    for (const top of best)
      for (let r = 0; r < targetCount; r++) total[r] += top[r]
    /** Linear bounds with variable i fixed to its j-th candidate. */
    const fixed = (i: number, j: number) => {
      const result = new Float64Array(targetCount)
      for (let r = 0; r < targetCount; r++)
        result[r] = total[r] - best[i][r] + scores[i][j][r]
      return result
    }
    return { total, fixed }
  }
  function box(domains: readonly (readonly string[])[]) {
    const lows: Float64Array[] = []
    const highs: Float64Array[] = []
    const totalLo = new Float64Array(inputCount)
    const totalHi = new Float64Array(inputCount)
    domains.forEach((domain, i) => {
      const inputs = contributes(i)
      const low = new Float64Array(inputCount)
      const high = new Float64Array(inputCount)
      for (const k of inputs) {
        low[k] = Number.POSITIVE_INFINITY
        high[k] = Number.NEGATIVE_INFINITY
      }
      for (const id of domain) {
        const values = contribution(i, id)
        for (const k of inputs) {
          if (values[k] < low[k]) low[k] = values[k]
          if (values[k] > high[k]) high[k] = values[k]
        }
      }
      for (const k of inputs) {
        totalLo[k] += low[k]
        totalHi[k] += high[k]
      }
      lows.push(low)
      highs.push(high)
    })
    const unclampedLo = totalLo.slice()
    const unclampedHi = totalHi.slice()
    const reachable = clamp(totalLo, totalHi)
    return {
      lows,
      highs,
      totalLo,
      totalHi,
      unclampedLo,
      unclampedHi,
      reachable,
    }
  }
  /**
   * Upper bounds of the targets with variable `i` fixed to `id`, or undefined
   * when the inputs leave the envelope (nothing is reachable).
   */
  function candidateBound(
    b: ReturnType<typeof box>,
    i: number,
    id: string,
    linear?: Float64Array
  ): Float64Array | undefined {
    // a candidate's box lies inside the region's
    if (!b.reachable) return undefined
    const values = contribution(i, id)
    // only the inputs of this variable differ from the region's box
    candidateLo.set(b.totalLo)
    candidateHi.set(b.totalHi)
    for (const k of contributes(i)) {
      let lo = b.unclampedLo[k] - b.lows[i][k] + values[k]
      let hi = b.unclampedHi[k] - b.highs[i][k] + values[k]
      if (envelopeLo && envelopeHi) {
        if (envelopeLo[k] > lo) lo = envelopeLo[k]
        if (envelopeHi[k] < hi) hi = envelopeHi[k]
        if (lo > hi) return undefined
      }
      candidateLo[k] = lo
      candidateHi[k] = hi
    }
    return uppers(intervals(candidateLo, candidateHi), linear)
  }
  const candidateLo = new Float64Array(inputCount)
  const candidateHi = new Float64Array(inputCount)
  // Candidate bounds of the last propagation that removed nothing: they were
  // computed on exactly the domains the search then branches on.
  let cache:
    | { domains: readonly (readonly string[])[]; bounds: Map<string, number>[] }
    | undefined
  const sameDomains = (
    a: readonly (readonly string[])[],
    b: readonly (readonly string[])[]
  ) =>
    a === b ||
    (a.length === b.length &&
      a.every(
        (domain, i) =>
          domain === b[i] ||
          (domain.length === b[i].length &&
            domain.every((id, j) => id === b[i][j]))
      ))
  /** Objective upper bounds of every candidate of variable `i`. */
  function objectiveBounds(
    b: ReturnType<typeof box>,
    domains: readonly (readonly string[])[],
    i: number,
    model: ReturnType<typeof linearModel>
  ) {
    return new Map(
      domains[i].map((id, j) => {
        const upper = candidateBound(b, i, id, model?.fixed(i, j))
        return [id, upper ? upper[0] : Number.NEGATIVE_INFINITY] as const
      })
    )
  }
  return {
    /** Supported subdomains, or undefined when no completion can improve. */
    propagate(
      domains: readonly (readonly string[])[],
      incumbent: number | undefined
    ): readonly (readonly string[])[] | undefined {
      cache = undefined
      if (domains.some((domain) => !domain.length)) return undefined
      const b = box(domains)
      if (!b.reachable) return undefined
      const model = linearModel(b, domains)
      if (
        prunes(uppers(intervals(b.totalLo, b.totalHi), model?.total), incumbent)
      )
        return undefined
      const bounds = domains.map(() => new Map<string, number>())
      let removed = false
      const result = domains.map((domain, i) => {
        const kept = domain.filter((id, j) => {
          const upper = candidateBound(b, i, id, model?.fixed(i, j))
          bounds[i].set(id, upper ? upper[0] : Number.NEGATIVE_INFINITY)
          return domain.length === 1 || !prunes(upper, incumbent)
        })
        if (kept.length === domain.length) return domain
        removed = true
        return kept
      })
      if (result.some((domain) => !domain.length)) return undefined
      if (!removed) cache = { domains, bounds }
      return result
    },
    /** Objective upper bound of each candidate of variable `i`. */
    upperBounds(
      domains: readonly (readonly string[])[],
      i: number
    ): Map<string, number> {
      if (cache && sameDomains(cache.domains, domains)) return cache.bounds[i]
      const b = box(domains)
      return objectiveBounds(b, domains, i, linearModel(b, domains))
    },
    /** Objective upper bounds of the candidates of every variable. */
    candidateBounds(
      domains: readonly (readonly string[])[]
    ): readonly ReadonlyMap<string, number>[] {
      if (!cache || !sameDomains(cache.domains, domains)) {
        const b = box(domains)
        const model = linearModel(b, domains)
        cache = {
          domains,
          bounds: domains.map((_, i) => objectiveBounds(b, domains, i, model)),
        }
      }
      return cache.bounds
    },
  }
}
