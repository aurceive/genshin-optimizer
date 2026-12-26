import type { TeamSearchPort } from './searchTeamOffThread.js'

/** In a module of its own: only `.mts` may read `import.meta` in this library. */
export const createTeamSearchWorker = (): TeamSearchPort =>
  new Worker(new URL('./searchTeamWorker.mts', import.meta.url), {
    type: 'module',
  })
