import { createRefitWorker } from './createRefitWorker.mjs'
import type { RefitInput, RefitResult } from './refit'

export type RefitCommand = RefitInput
export type RefitReply =
  | { reply: 'progress'; done: number; total: number }
  | { reply: 'done'; result: RefitResult }
  | { reply: 'error'; message: string }

/** `refitBuilds` in a worker: it takes seconds. The returned function stops it. */
export function refitOffThread(
  input: RefitInput,
  {
    onProgress,
    onDone,
    onError,
  }: {
    onProgress: (done: number, total: number) => void
    onDone: (result: RefitResult) => void
    onError: (message: string) => void
  }
): () => void {
  const worker = createRefitWorker()
  worker.onmessage = ({ data }: MessageEvent<RefitReply>) => {
    if (data.reply === 'progress') onProgress(data.done, data.total)
    else {
      worker.terminate()
      if (data.reply === 'done') onDone(data.result)
      else onError(data.message)
    }
  }
  worker.onerror = ({ message }) => {
    worker.terminate()
    onError(message || 'The worker failed to start')
  }
  worker.postMessage(input satisfies RefitCommand)
  return () => worker.terminate()
}
