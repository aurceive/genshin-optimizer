import {
  type RefitInput,
  type RefitResult,
  refitOffThread,
} from '@genshin-optimizer/gi/upopt'
import { useEffect, useState } from 'react'

/** How often the progress is worth showing, in percent. */
const PROGRESS_STEP = 5

export type RefitState = {
  /** In percent; undefined unless the search is running. */
  progress?: number
  result?: RefitResult
  error?: string
}

/** Searches the builds for upgrades whenever the input is another object. */
export function useRefit(input: RefitInput | undefined): RefitState {
  const [state, setState] = useState<RefitState & { input?: RefitInput }>({})
  useEffect(() => {
    if (!input) return
    return refitOffThread(input, {
      onProgress: (done, total) => {
        const percent = (100 * done) / total
        const progress = percent - (percent % PROGRESS_STEP)
        setState((old) =>
          old.input === input && old.progress === progress
            ? old
            : { input, progress }
        )
      },
      onDone: (result) => setState({ input, result }),
      onError: (error) => {
        console.error(error)
        setState({ input, error })
      },
    })
  }, [input])
  if (!input) return {}
  // what is left of the last input says nothing about this one
  return state.input === input ? state : { progress: 0 }
}
