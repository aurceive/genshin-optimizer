import { insertIntoExpression } from './insertIntoExpression'

/** `|` marks the cursor, or both ends of the selection. */
function insert(marked: string, ...snippets: string[]) {
  let [start, end] = [marked.indexOf('|'), marked.lastIndexOf('|')]
  let text = marked.replaceAll('|', '')
  if (end > start) end--
  for (const snippet of snippets) {
    const next = insertIntoExpression(text, start, end, snippet)
    text = next.text
    start = end = next.caret
  }
  return `${text.slice(0, start)}|${text.slice(start)}`
}

it('joins chips into a valid expression', () => {
  expect(insert('|', '[A: x]', '[B: y (2)]')).toBe('[A: x] + [B: y (2)]|')
  expect(insert('|', 'min()', '[A: x]', '[B: y]')).toBe('min([A: x], [B: y]|)')
  expect(insert('|', 'max()', 'min()', '[A: x]')).toBe('max(min([A: x]|))')
  expect(insert('2|', 'avg()')).toBe('2 + avg(|)')
})

it('keeps the operator that is already there', () => {
  expect(insert('[A: x] *|', '[B: y]')).toBe('[A: x] * [B: y]|')
  expect(insert('[A: x] - |', '[B: y]')).toBe('[A: x] - [B: y]|')
  expect(insert('min([A: x],|)', '[B: y]')).toBe('min([A: x], [B: y]|)')
})

it('separates by the innermost parentheses', () => {
  expect(insert('min(([A: x]|))', '[B: y]')).toBe('min(([A: x] + [B: y]|))')
  expect(insert('([A: x])|', '[B: y]')).toBe('([A: x]) + [B: y]|')
  expect(insert('min(1)|', '[B: y]')).toBe('min(1) + [B: y]|')
})

it('separates from what follows', () => {
  expect(insert('|[A: x]', '[B: y]')).toBe('[B: y]| + [A: x]')
  expect(insert('min(|1)', '[B: y]')).toBe('min([B: y]|, 1)')
  expect(insert('|* 2', '[B: y]')).toBe('[B: y]|* 2')
})

it('replaces the selection and never splits a member target', () => {
  expect(insert('2 * |[A: x]|', '[B: y]')).toBe('2 * [B: y]|')
  expect(insert('[A|: x] / 2', '[B: y]')).toBe('[A: x] + [B: y]| / 2')
  expect(insert('1|0', '[B: y]')).toBe('10 + [B: y]|')
})
