/** Member targets, numbers, words and single characters of an expression. */
const token = /\[[^\]]*\]?|(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?|[a-z_]+|\S/gi
const isWord = (text: string | undefined) => !!text && /^[a-z_]/i.test(text)
const isOperand = (text: string) => /^[[(\d.a-z_]/i.test(text)

/**
 * Puts a member target `[…]` or a function `name()` in place of the selection of
 * a team expression, with what is needed to keep it valid: a `+` next to another
 * operand, a comma between the arguments of a function. The cursor ends up after
 * a member target and between the parentheses of a function.
 */
export function insertIntoExpression(
  text: string,
  start: number,
  end: number,
  snippet: string
): { text: string; caret: number } {
  const tokens = [...text.matchAll(token)].map(({ 0: text, index }) => ({
    text,
    start: index,
    end: index + text.length,
  }))
  // a cursor inside a token goes behind it
  if (start === end)
    start = end =
      tokens.find((t) => t.start < start && start < t.end)?.end ?? start
  const before = tokens.filter((t) => t.end <= start)
  /** Whether each open parenthesis belongs to a function. */
  const open: boolean[] = []
  before.forEach(({ text }, i) => {
    if (text === '(') open.push(isWord(before[i - 1]?.text))
    if (text === ')') open.pop()
  })
  const separator = open.at(-1) ? ', ' : ' + '
  const last = before.at(-1)?.text
  const next = tokens.find((t) => t.start >= end)?.text

  let head = text.slice(0, start)
  if (last && (last === ')' || (last !== '(' && isOperand(last))))
    head = head.trimEnd() + separator
  else if (last && last !== '(' && !/\s$/.test(head)) head += ' '
  let tail = text.slice(end)
  if (next && isOperand(next)) tail = separator + tail.trimStart()
  return {
    text: head + snippet + tail,
    caret: head.length + snippet.length - (snippet.endsWith(')') ? 1 : 0),
  }
}
