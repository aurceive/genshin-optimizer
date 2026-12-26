import './devWorker.js'
import {
  createTeamSearchHost,
  type TeamSearchCommand,
  type TeamSearchReply,
} from './searchTeamHost.js'

declare function postMessage(reply: TeamSearchReply): void

// The page must not import this: where a module of the page starts the same
// worker as one of a worker, Vite leaves the file out of the build.
const createSearchWorker = () =>
  new Worker(new URL('./searchWorker.mts', import.meta.url), { type: 'module' })

const handle = createTeamSearchHost(
  (reply) => postMessage(reply),
  createSearchWorker
)
onmessage = ({ data }: MessageEvent<TeamSearchCommand>) => void handle(data)
