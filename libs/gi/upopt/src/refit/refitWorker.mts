import { refitBuilds } from './refit.js'
import type { RefitCommand, RefitReply } from './refitOffThread.js'

declare function postMessage(reply: RefitReply): void

onmessage = ({ data }: MessageEvent<RefitCommand>) => {
  try {
    const result = refitBuilds(data, (done, total) =>
      postMessage({ reply: 'progress', done, total })
    )
    postMessage({ reply: 'done', result })
  } catch (error) {
    postMessage({
      reply: 'error',
      message: error instanceof Error ? error.message : String(error),
    })
  }
}
