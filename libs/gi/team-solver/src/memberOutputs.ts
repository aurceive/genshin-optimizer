import type { OptNode } from '@genshin-optimizer/gi/wr'
import { dynRead, prod, sum } from '@genshin-optimizer/gi/wr'

/**
 * Split folded team targets at the borders between members.
 *
 * A target is a function of every member's aggregated stats, but a member
 * enters it only through a few numbers: the largest subexpressions that read
 * nothing but this member (e.g. its total EM, or its crit multiplier). These
 * are the member's `outputs`; `joint` is the rest of the targets, reading
 * `outputKey(member, i)` in their place. Substituting the outputs into `joint`
 * gives the targets back up to floating-point rounding, since only terms of
 * sums and products are regrouped. Constant terms and factors stay in `joint`,
 * so multiples of one number are one output. The exception is where a part
 * without them may be negative, such as what a soft goal adds to 1: factors that
 * keep their sign have better bounds, so such an expression is one output.
 */
export function splitMemberOutputs(
  roots: readonly OptNode[],
  memberOf: (key: string) => number,
  memberCount: number,
  mayBeNegative: (node: OptNode) => boolean
): { outputs: OptNode[][]; joint: OptNode[] } {
  const NOBODY = -1
  const MIXED = -2
  const owners = new Map<OptNode, number>()
  function ownerOf(node: OptNode): number {
    let owner = owners.get(node)
    if (owner !== undefined) return owner
    owner = NOBODY
    if (node.operation === 'read') owner = memberOf(node.path[1])
    else
      for (const operand of node.operands as OptNode[]) {
        const other = ownerOf(operand)
        if (other === NOBODY || other === owner) continue
        owner = owner === NOBODY ? other : MIXED
      }
    owners.set(node, owner)
    return owner
  }
  const outputs: OptNode[][] = Array.from({ length: memberCount }, () => [])
  const ids = new Map<OptNode, string>()
  const idBySignature = new Map<string, string>()
  /** Equal for equal expressions, even when they are different objects. */
  function idOf(node: OptNode): string {
    let id = ids.get(node)
    if (id !== undefined) return id
    const signature =
      node.operation === 'const'
        ? `const ${node.value}`
        : node.operation === 'read'
          ? `read ${node.path.join('.')}`
          : `${node.operation} ${(node.operands as OptNode[]).map(idOf).join(' ')}`
    id = idBySignature.get(signature)
    if (id === undefined) {
      id = `${idBySignature.size}`
      idBySignature.set(signature, id)
    }
    ids.set(node, id)
    return id
  }
  const reads = new Map<string, OptNode>()
  function output(member: number, node: OptNode): OptNode {
    const id = idOf(node)
    let read = reads.get(id)
    if (!read) {
      read = dynRead(outputKey(member, outputs[member].length)) as OptNode
      outputs[member].push(node)
      reads.set(id, read)
    }
    return read
  }
  const combine = (operation: 'add' | 'mul', operands: OptNode[]): OptNode =>
    operands.length === 1
      ? operands[0]
      : operation === 'add'
        ? sum(...operands)
        : prod(...operands)
  /** Whether an output would be negative at times, but not the whole node. */
  function needsConstants(node: OptNode): boolean {
    if (mayBeNegative(node)) return false
    const isSplit = ({ operation }: OptNode) =>
      operation === 'add' || operation === 'mul'
    const parts = (node: OptNode): OptNode[] => {
      if (!isSplit(node)) return [node]
      const own = (node.operands as OptNode[]).filter(
        (operand) => ownerOf(operand) >= 0
      )
      return own.length === 1
        ? parts(own[0])
        : [combine(node.operation as 'add' | 'mul', own)]
    }
    return isSplit(node) && parts(node).some(mayBeNegative)
  }
  const done = new Map<OptNode, OptNode>()
  function rebuild(node: OptNode): OptNode {
    const cached = done.get(node)
    if (cached) return cached
    const owner = ownerOf(node)
    const operands = node.operands as OptNode[]
    let result: OptNode
    if (owner === NOBODY) result = node
    else if (owner >= 0 && needsConstants(node)) result = output(owner, node)
    else if (node.operation === 'add' || node.operation === 'mul') {
      // the part of each member, then everything else
      const parts = new Map<number, OptNode[]>()
      const rest: OptNode[] = []
      for (const operand of operands) {
        const part = ownerOf(operand)
        if (part < 0) rest.push(rebuild(operand))
        else {
          const list = parts.get(part)
          if (list) list.push(operand)
          else parts.set(part, [operand])
        }
      }
      for (const [member, list] of parts)
        rest.push(
          list.length === 1
            ? rebuild(list[0])
            : output(member, combine(node.operation, list))
        )
      result = combine(node.operation, rest)
    } else if (owner >= 0) result = output(owner, node)
    else
      result = {
        ...node,
        operands: operands.map(rebuild),
      } as OptNode
    done.set(node, result)
    return result
  }
  const joint = roots.map(rebuild)
  return { outputs, joint }
}

export const outputKey = (member: number, index: number) =>
  JSON.stringify([member, index])
