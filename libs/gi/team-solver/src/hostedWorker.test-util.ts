import { createSearchHost, type SearchReply } from './searchHost.js'
import type { SearchPort } from './solveTeam.js'

/** A worker on this thread. `intercept` may change or drop its replies. */
export function hostedWorker(
  intercept: (reply: SearchReply) => SearchReply | undefined = (reply) => reply,
  shareAfterMs?: number
): SearchPort {
  let ended = false
  const port: SearchPort = {
    postMessage: (command) => {
      const copy = structuredClone(command)
      setTimeout(() => !ended && void handle(copy), 0)
    },
    terminate: () => {
      ended = true
      stop()
    },
    onmessage: null,
    onerror: null,
  }
  const { handle, stop } = createSearchHost((reply) => {
    const data = intercept(structuredClone(reply))
    if (data && !ended) port.onmessage?.({ data } as MessageEvent<SearchReply>)
  }, shareAfterMs)
  return port
}
