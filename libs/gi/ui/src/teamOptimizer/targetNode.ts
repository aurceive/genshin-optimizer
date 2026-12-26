import { objPathValue } from '@genshin-optimizer/common/util'
import type { Data, NumNode } from '@genshin-optimizer/gi/wr'

/**
 * The formula that a custom target's path leads to; undefined if there is none,
 * where the calculator would count zero.
 */
export function customTargetNode(
  data: Data | undefined,
  path: readonly string[]
): NumNode | undefined {
  const steps = path.flatMap((step) =>
    step === 'meta' ? [] : step === 'ops' ? ['operands'] : [step]
  )
  const node =
    steps[0] === 'teamBuff'
      ? steps[1] && objPathValue(data?.teamBuff, steps[1].split(':'))
      : objPathValue(data?.display, steps)
  return node && typeof node === 'object' && 'operation' in node
    ? (node as NumNode)
    : undefined
}
