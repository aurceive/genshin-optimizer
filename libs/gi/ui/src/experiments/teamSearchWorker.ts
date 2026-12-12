import './teamSearchWorkerGlobals'
import {
  createTeamSearchHost,
  type TeamSearchCommand,
  type TeamSearchReply,
} from './teamSearchWorkerHost'

declare function postMessage(reply: TeamSearchReply): void

const handle = createTeamSearchHost((reply) => postMessage(reply))
onmessage = ({ data }: MessageEvent<TeamSearchCommand>) => void handle(data)
