import type { NumNode } from '@genshin-optimizer/gi/wr'
import {
  constant,
  frac,
  max,
  min,
  prod,
  sum,
  threshold,
} from '@genshin-optimizer/gi/wr'

/**
 * Team target expressions: arithmetic over the custom targets of team members.
 *
 * Syntax:
 * - a member target is `[Character: target name]` (the first `:` separates
 *   the character key from the custom target name);
 * - numbers, `+ - * /`, unary `-`, parentheses;
 * - functions `min(...)`, `max(...)`, `avg(...)`, `clamp(lo, hi, x)`,
 *   `sum_fraction(a, b)` = a / (a + b), and
 *   `threshold(x, t, pass, fail)` = x >= t ? pass : fail.
 *
 * Example: `([Mitya: DMG*ERM] + [Odette: DMG]) * threshold([Valeriy: Fav prob], 0.9397, 1, 0)`.
 */
export type TeamExpression =
  | { type: 'const'; value: number }
  | { type: 'ref'; character: string; target: string }
  | {
      type: 'op'
      op: '+' | '-' | '*' | '/'
      args: [TeamExpression, TeamExpression]
    }
  | { type: 'neg'; arg: TeamExpression }
  | { type: 'call'; name: TeamFunction; args: TeamExpression[] }

export const teamFunctions = {
  min: { min: 1, max: Number.POSITIVE_INFINITY },
  max: { min: 1, max: Number.POSITIVE_INFINITY },
  avg: { min: 1, max: Number.POSITIVE_INFINITY },
  clamp: { min: 3, max: 3 },
  sum_fraction: { min: 2, max: 2 },
  threshold: { min: 4, max: 4 },
} as const
export type TeamFunction = keyof typeof teamFunctions

export class TeamExpressionError extends Error {
  constructor(
    message: string,
    readonly position: number
  ) {
    super(`${message} (at ${position + 1})`)
  }
}

export function parseTeamExpression(text: string): TeamExpression {
  let pos = 0
  const skip = () => {
    while (pos < text.length && /\s/.test(text[pos])) pos++
  }
  const fail = (message: string): never => {
    throw new TeamExpressionError(message, pos)
  }
  const peek = () => {
    skip()
    return text[pos]
  }
  const expect = (char: string) => {
    if (peek() !== char) fail(`Expected "${char}"`)
    pos++
  }
  function expression(): TeamExpression {
    let left = term()
    for (let next = peek(); next === '+' || next === '-'; next = peek()) {
      pos++
      left = { type: 'op', op: next, args: [left, term()] }
    }
    return left
  }
  function term(): TeamExpression {
    let left = unary()
    for (let next = peek(); next === '*' || next === '/'; next = peek()) {
      pos++
      left = { type: 'op', op: next, args: [left, unary()] }
    }
    return left
  }
  function unary(): TeamExpression {
    if (peek() === '-') {
      pos++
      return { type: 'neg', arg: unary() }
    }
    if (peek() === '+') {
      pos++
      return unary()
    }
    return primary()
  }
  function primary(): TeamExpression {
    const next = peek()
    if (next === undefined) return fail('Unexpected end of expression')
    if (next === '(') {
      pos++
      const inner = expression()
      expect(')')
      return inner
    }
    if (next === '[') {
      const start = pos
      const end = text.indexOf(']', pos)
      if (end < 0) return fail('Unclosed "["')
      const body = text.slice(pos + 1, end)
      const colon = body.indexOf(':')
      const character = body.slice(0, colon).trim()
      const target = body.slice(colon + 1).trim()
      if (colon < 0 || !character || !target) {
        pos = start
        return fail('Expected [Character: target name]')
      }
      pos = end + 1
      return { type: 'ref', character, target }
    }
    const number = /^(\d+\.?\d*|\.\d+)(e[+-]?\d+)?/i.exec(text.slice(pos))
    if (number) {
      pos += number[0].length
      return { type: 'const', value: Number(number[0]) }
    }
    const word = /^[a-z_]+/i.exec(text.slice(pos))
    if (word) {
      const name = word[0].toLowerCase()
      if (!(name in teamFunctions)) return fail(`Unknown function "${word[0]}"`)
      const start = pos
      pos += word[0].length
      expect('(')
      const args = [expression()]
      while (peek() === ',') {
        pos++
        args.push(expression())
      }
      expect(')')
      const arity = teamFunctions[name as TeamFunction]
      if (args.length < arity.min || args.length > arity.max) {
        pos = start
        return fail(`Wrong number of arguments for ${name}`)
      }
      return { type: 'call', name: name as TeamFunction, args }
    }
    return fail(`Unexpected "${next}"`)
  }
  const result = expression()
  if (peek() !== undefined) fail(`Unexpected "${peek()}"`)
  return result
}

/** Distinct member targets used by an expression, in order of appearance. */
export function teamExpressionRefs(
  expression: TeamExpression
): { character: string; target: string }[] {
  const refs = new Map<string, { character: string; target: string }>()
  const visit = (e: TeamExpression) => {
    switch (e.type) {
      case 'ref':
        refs.set(JSON.stringify([e.character, e.target]), e)
        break
      case 'op':
      case 'call':
        e.args.forEach(visit)
        break
      case 'neg':
        visit(e.arg)
        break
    }
  }
  visit(expression)
  return [...refs.values()].map(({ character, target }) => ({
    character,
    target,
  }))
}

/** Numeric value of an expression; `leaf` gives each member target's value. */
export function evaluateTeamExpression(
  expression: TeamExpression,
  leaf: (character: string, target: string) => number
): number {
  const visit = (e: TeamExpression): number => {
    switch (e.type) {
      case 'const':
        return e.value
      case 'ref':
        return leaf(e.character, e.target)
      case 'neg':
        return -visit(e.arg)
      case 'op': {
        const [a, b] = e.args.map(visit)
        return e.op === '+'
          ? a + b
          : e.op === '-'
            ? a - b
            : e.op === '*'
              ? a * b
              : a / b
      }
      case 'call': {
        const args = e.args.map(visit)
        switch (e.name) {
          case 'min':
            return Math.min(...args)
          case 'max':
            return Math.max(...args)
          case 'avg':
            return args.reduce((x, y) => x + y, 0) / args.length
          case 'clamp':
            return Math.min(args[1], Math.max(args[0], args[2]))
          case 'sum_fraction':
            return args[0] / (args[0] + args[1])
          case 'threshold':
            return args[0] >= args[1] ? args[2] : args[3]
        }
      }
    }
  }
  return visit(expression)
}

/** WR formula of an expression; `leaf` gives each member target's node. */
export function teamExpressionNode(
  expression: TeamExpression,
  leaf: (character: string, target: string) => NumNode
): NumNode {
  const visit = (e: TeamExpression): NumNode => {
    switch (e.type) {
      case 'const':
        return constant(e.value)
      case 'ref':
        return leaf(e.character, e.target)
      case 'neg':
        return prod(-1, visit(e.arg))
      case 'op': {
        const [a, b] = e.args.map(visit)
        switch (e.op) {
          case '+':
            return sum(a, b)
          case '-':
            return sum(a, prod(-1, b))
          case '*':
            return prod(a, b)
          case '/':
            // sum_frac(1, b - 1) = 1 / b, as the custom target parser does
            return prod(a, frac(1, sum(-1, b)))
        }
        break
      }
      case 'call': {
        const args = e.args.map(visit)
        switch (e.name) {
          case 'min':
            return min(...args)
          case 'max':
            return max(...args)
          case 'avg':
            return prod(1 / args.length, sum(...args))
          case 'clamp':
            return min(args[1], max(args[0], args[2]))
          case 'sum_fraction':
            return frac(args[0], args[1])
          case 'threshold':
            return threshold(args[0], args[1], args[2], args[3])
        }
      }
    }
    throw new Error('Unreachable team expression')
  }
  return visit(expression)
}

/** Canonical text of an expression (used to store and compare targets). */
export function formatTeamExpression(expression: TeamExpression): string {
  const visit = (e: TeamExpression, parent: number): string => {
    switch (e.type) {
      case 'const':
        return String(e.value)
      case 'ref':
        return `[${e.character}: ${e.target}]`
      case 'neg':
        return `-${visit(e.arg, 3)}`
      case 'op': {
        const level = e.op === '+' || e.op === '-' ? 1 : 2
        const text = `${visit(e.args[0], level)} ${e.op} ${visit(e.args[1], level + 1)}`
        return level < parent ? `(${text})` : text
      }
      case 'call':
        return `${e.name}(${e.args.map((arg) => visit(arg, 0)).join(', ')})`
    }
  }
  return visit(expression, 0)
}
