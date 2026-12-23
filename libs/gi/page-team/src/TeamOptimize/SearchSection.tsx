import { useDataManagerEntries } from '@genshin-optimizer/common/database-ui'
import { CardThemed, DropdownButton } from '@genshin-optimizer/common/ui'
import { range, timeString } from '@genshin-optimizer/common/util'
import type {
  TeamOptimizeSettings,
  TeamRegionCheckpoint,
} from '@genshin-optimizer/gi/db'
import { useDatabase } from '@genshin-optimizer/gi/db-ui'
import {
  exportTeamProblem,
  provenLimit,
  teamProblemFileName,
  useNumWorkers,
} from '@genshin-optimizer/gi/ui'
import CloseIcon from '@mui/icons-material/Close'
import DeleteForeverIcon from '@mui/icons-material/DeleteForever'
import DownloadIcon from '@mui/icons-material/Download'
import MoreVertIcon from '@mui/icons-material/MoreVert'
import PlayArrowIcon from '@mui/icons-material/PlayArrow'
import TrendingUpIcon from '@mui/icons-material/TrendingUp'
import {
  Alert,
  Box,
  Button,
  ButtonGroup,
  CardContent,
  IconButton,
  LinearProgress,
  Menu,
  MenuItem,
  TextField,
  Typography,
} from '@mui/material'
import { useEffect, useState } from 'react'
import { Trans, useTranslation } from 'react-i18next'
import { formatValue } from './format'
import ResultCard from './ResultCard'
import type { TeamSearchRun } from './searchStore'
import TargetLabel from './TargetLabel'
import {
  searchConfig,
  settingsFromConfig,
  type TeamSearchConfig,
  targetRef,
} from './targets'
import { teamSearchStore, useTeamSearch } from './teamSearch'

/** Controls and progress of the search, and the best team below them. */
export default function SearchSection({
  teamId,
  settings,
  onSettings,
}: {
  teamId: string
  settings: TeamOptimizeSettings
  onSettings: (settings: TeamOptimizeSettings) => void
}) {
  const { t } = useTranslation(['page_team', 'page_character_optimize'])
  const database = useDatabase()
  const run = useTeamSearch((run) =>
    run?.database === database && run.teamId === teamId ? run : undefined
  )
  const running = !!run?.running
  const otherRunning = useTeamSearch(
    (run) =>
      !!run?.running && (run.database !== database || run.teamId !== teamId)
  )
  const [threads, nativeThreads, setThreads] = useNumWorkers()
  const [selectedRunId, setSelectedRunId] = useState('')
  const [invalid, setInvalid] = useState('')
  const [menu, setMenu] = useState<HTMLElement | null>(null)
  useEffect(() => setInvalid(''), [settings])
  const savedRuns = useDataManagerEntries(database.teamOptimizerCheckpoints)
    .filter(
      (entry): entry is [string, TeamRegionCheckpoint] =>
        entry[1].teamId === teamId && entry[1].version === 6
    )
    .sort((a, b) => b[1].timestamp - a[1].timestamp)
  const saved = savedRuns.find(([id]) => id === selectedRunId) ?? savedRuns[0]

  // A run that has not reported anything yet leaves the saved result in place.
  const live = run && (run.running || run.event) ? run : undefined
  const state = live ? live.event?.state : saved?.[1].state
  const status = live
    ? live.running
      ? 'running'
      : (live.event?.reason ?? 'failed')
    : saved && (saved[1].status === 'running' ? 'interrupted' : saved[1].status)
  const config = live ? live.config : saved?.[1].config
  const resumable =
    !running &&
    !!saved &&
    status !== 'exhausted' &&
    saved[1].state.frontier.length > 0
  const error =
    run?.error ??
    (!live && saved?.[1].status === 'failed'
      ? saved[1].failureMessage
      : undefined)

  function start(resume: boolean) {
    const config = resume
      ? saved?.[1].config
      : searchConfig(database, teamId, settings)
    if (!config) {
      setInvalid(t('teamOptimizer.invalidSettings'))
      return
    }
    setInvalid('')
    setSelectedRunId('')
    teamSearchStore.start({
      database,
      teamId,
      config,
      threads,
      ...(resume &&
        saved && {
          resume: { runId: saved[0], elapsedMs: saved[1].elapsedMs },
        }),
    })
  }

  function exportProblem() {
    setMenu(null)
    const config = searchConfig(database, teamId, settings)
    if (!config) {
      setInvalid(t('teamOptimizer.invalidSettings'))
      return
    }
    try {
      const problem = exportTeamProblem(
        database,
        teamId,
        config.objective,
        config.constraints
      )
      const url = URL.createObjectURL(
        new Blob([JSON.stringify(problem)], { type: 'application/json' })
      )
      const link = document.createElement('a')
      link.href = url
      link.download = teamProblemFileName(problem)
      link.click()
      URL.revokeObjectURL(url)
    } catch (failure) {
      setInvalid(failure instanceof Error ? failure.message : String(failure))
    }
  }

  return (
    <>
      <Box display="flex" gap={1} flexWrap="wrap">
        <ButtonGroup>
          <DropdownButton
            disabled={running || otherRunning}
            title={
              <Trans
                t={t}
                i18nKey="page_character_optimize:thread"
                count={threads}
              >
                {{ count: threads } as any} Threads
              </Trans>
            }
          >
            {range(1, nativeThreads)
              .reverse()
              .map((count) => (
                <MenuItem key={count} onClick={() => setThreads(count)}>
                  <Trans
                    t={t}
                    i18nKey="page_character_optimize:thread"
                    count={count}
                  >
                    {{ count } as any} Threads
                  </Trans>
                </MenuItem>
              ))}
          </DropdownButton>
          {running || otherRunning ? (
            <Button
              color="error"
              startIcon={<CloseIcon />}
              disabled={run?.stopping}
              onClick={() => teamSearchStore.stop()}
            >
              {otherRunning
                ? t('teamOptimizer.stopOther')
                : t('teamOptimizer.stop')}
            </Button>
          ) : (
            <Button
              color="success"
              startIcon={<TrendingUpIcon />}
              onClick={() => start(false)}
            >
              {t('teamOptimizer.start')}
            </Button>
          )}
        </ButtonGroup>
        {resumable && !otherRunning && (
          <Button
            color="info"
            startIcon={<PlayArrowIcon />}
            onClick={() => start(true)}
          >
            {t('teamOptimizer.resume')}
          </Button>
        )}
        <Box flexGrow={1} />
        <IconButton
          title={t('teamOptimizer.more')}
          onClick={(e) => setMenu(e.currentTarget)}
        >
          <MoreVertIcon />
        </IconButton>
        <Menu anchorEl={menu} open={!!menu} onClose={() => setMenu(null)}>
          <MenuItem onClick={exportProblem} disabled={running}>
            <DownloadIcon sx={{ mr: 1 }} />
            {t('teamOptimizer.exportProblem')}
          </MenuItem>
        </Menu>
      </Box>
      {invalid && <Alert severity="error">{invalid}</Alert>}
      {error && <Alert severity="error">{error}</Alert>}
      {/* Such a search leaves nothing to show: what follows is an earlier one. */}
      {run && !running && !run.event && !run.error && (
        <Alert severity="info">{t('teamOptimizer.stoppedEarly')}</Alert>
      )}
      {(running || state) && (
        <ProgressCard run={live} state={state} status={status}>
          {!running && !!savedRuns.length && (
            <Box display="flex" gap={1} alignItems="center">
              <TextField
                select
                fullWidth
                size="small"
                label={t('teamOptimizer.history')}
                value={saved?.[0] ?? ''}
                onChange={(e) => {
                  const chosen = savedRuns.find(([id]) => id === e.target.value)
                  if (!chosen) return
                  setSelectedRunId(chosen[0])
                  teamSearchStore.dismiss()
                  // the form shows what the chosen search looked for
                  const form = settingsFromConfig(
                    database,
                    teamId,
                    chosen[1].config
                  )
                  if (form) onSettings(form)
                }}
              >
                {savedRuns.map(([id, checkpoint]) => (
                  <MenuItem key={id} value={id}>
                    {new Date(checkpoint.timestamp).toLocaleString()} —{' '}
                    <Objective teamId={teamId} config={checkpoint.config} />
                  </MenuItem>
                ))}
              </TextField>
              <IconButton
                color="error"
                title={t('teamOptimizer.deleteRun')}
                disabled={!saved}
                onClick={() => {
                  if (!saved) return
                  teamSearchStore.dismiss()
                  database.teamOptimizerCheckpoints.remove(saved[0])
                  setSelectedRunId('')
                }}
              >
                <DeleteForeverIcon />
              </IconButton>
            </Box>
          )}
        </ProgressCard>
      )}
      {state?.best && config && (
        <ResultCard
          teamId={teamId}
          best={state.best}
          config={config}
          proven={status === 'exhausted'}
        />
      )}
    </>
  )
}

/** The objective of a saved search, by name if the team still has it. */
export function Objective({
  teamId,
  config,
}: {
  teamId: string
  config: TeamSearchConfig
}) {
  const database = useDatabase()
  const ref = targetRef(database, teamId, config.objective)
  if (ref) return <TargetLabel target={ref} />
  return (
    <span>
      {'expression' in config.objective
        ? config.objective.expression
        : config.objective.customTarget}
    </span>
  )
}

function ElapsedTime({ before, start, end }: TeamSearchRun['time']) {
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    if (end !== undefined) return undefined
    setNow(Date.now())
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [end])
  return <>{timeString(before + Math.max(0, (end ?? now) - start))}</>
}

function ProgressCard({
  run,
  state,
  status,
  children,
}: {
  run: TeamSearchRun | undefined
  state: TeamRegionCheckpoint['state'] | undefined
  status: string | undefined
  children: React.ReactNode
}) {
  const { t } = useTranslation('page_team')
  const running = !!run?.running
  const exhausted = status === 'exhausted'
  const best = state?.best?.evaluation.objective
  const limit = state && !exhausted ? provenLimit(state) : undefined
  return (
    <CardThemed bgt="light">
      {/* How much is left cannot be known, so there is no percentage. */}
      {running && <LinearProgress />}
      <CardContent sx={{ display: 'flex', flexDirection: 'column', gap: 1 }}>
        <Typography>
          <strong>
            {running
              ? run.stopping
                ? t('teamOptimizer.status.stopping')
                : run.starts?.prepared
                  ? t('teamOptimizer.status.searching')
                  : t('teamOptimizer.status.preparing')
              : exhausted
                ? t(
                    `teamOptimizer.status.${best === undefined ? 'noTeam' : 'proven'}`
                  )
                : t(`teamOptimizer.status.${status}`)}
          </strong>{' '}
          {run && (
            <>
              {t('teamOptimizer.elapsed')}: <ElapsedTime {...run.time} />
            </>
          )}
        </Typography>
        {running && best !== undefined && (
          <Typography>
            {t('teamOptimizer.bestSoFar', { value: formatValue(best) })}
          </Typography>
        )}
        {limit !== undefined && (
          <Typography variant="body2" color="text.secondary">
            {t('teamOptimizer.limit', { value: formatValue(limit) })}
            {best !== undefined &&
              best > 0 &&
              ` (+${((limit / best - 1) * 100).toFixed(1)}%)`}
          </Typography>
        )}
        {children}
      </CardContent>
    </CardThemed>
  )
}
