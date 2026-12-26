import {
  createSearchHost,
  type SearchCommand,
  type SearchReply,
} from '@genshin-optimizer/gi/team-solver'

declare function postMessage(reply: SearchReply): void

const { handle } = createSearchHost((reply) => postMessage(reply))
onmessage = ({ data }: MessageEvent<SearchCommand>) => void handle(data)
