import type { TeamConstraint, TeamTargetSpec } from '@genshin-optimizer/gi/db'
import type { TeamSearchOptions } from '@genshin-optimizer/gi/team-solver'
import { compileUpgradeTarget, type UpgradeTarget } from './compile'
import { TeamTargetValueError } from './problem'
import {
  openSearchDatabase,
  searchTeam,
  type TeamSearchDatabase,
  type TeamSearchProgress,
  type TeamSearchSpec,
} from './searchTeam'

export type TeamSearchCommand =
  /** Must come first, and only once. */
  | {
      command: 'search'
      database: TeamSearchDatabase
      teamId: string
      config: TeamSearchSpec
      threads?: number
    }
  /** The last progress still follows. */
  | { command: 'stop' }
  /** `compileUpgradeTarget`; alone, without a search. */
  | {
      command: 'compileUpgrade'
      database: TeamSearchDatabase
      teamId: string
      teamCharId: string
      target: TeamTargetSpec
      constraints: readonly TeamConstraint[]
    }

export type TeamSearchReply =
  /** Without `best` or `curve` they are those of the last progress, if any. */
  | { reply: 'progress'; progress: TeamSearchProgress }
  | { reply: 'done' }
  | { reply: 'compiled'; target: UpgradeTarget }
  /** `target`: the one of a `TeamTargetValueError`. */
  | { reply: 'error'; message: string; target?: TeamTargetSpec }

/** The worker's side of `searchTeamOffThread`, apart from `self` for tests. */
export function createTeamSearchHost(
  post: (reply: TeamSearchReply) => void,
  createWorker: TeamSearchOptions['createWorker']
) {
  const controller = new AbortController()
  return async (data: TeamSearchCommand) => {
    if (data.command === 'stop') {
      controller.abort()
      return
    }
    try {
      if (data.command === 'compileUpgrade') {
        const { teamId, teamCharId, target, constraints } = data
        post({
          reply: 'compiled',
          target: compileUpgradeTarget(
            openSearchDatabase(data.database),
            teamId,
            teamCharId,
            target,
            constraints
          ),
        })
        return
      }
      const { database, teamId, config, threads } = data
      let last: TeamSearchProgress | undefined
      for await (const progress of searchTeam(database, teamId, config, {
        createWorker,
        threads,
        signal: controller.signal,
      })) {
        const { best, curve, ...rest } = progress
        post({
          reply: 'progress',
          progress: {
            ...rest,
            ...(best !== last?.best && { best }),
            ...(curve !== last?.curve && { curve }),
          },
        })
        last = progress
      }
      post({ reply: 'done' })
    } catch (error) {
      post({
        reply: 'error',
        message: error instanceof Error ? error.message : String(error),
        ...(error instanceof TeamTargetValueError && { target: error.target }),
      })
    }
  }
}
