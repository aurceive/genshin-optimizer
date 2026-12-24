import { useDataManagerEntries } from '@genshin-optimizer/common/database-ui'
import { CardThemed, DropdownButton } from '@genshin-optimizer/common/ui'
import { range, timeString } from '@genshin-optimizer/common/util'
import type {
  TeamOptimizeSettings,
  TeamTargetSpec,
} from '@genshin-optimizer/gi/db'
import { useDatabase } from '@genshin-optimizer/gi/db-ui'
import {
  exportTeamProblem,
  type TeamSearchProgress,
  TeamTargetValueError,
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
import { searchConfig, settingsFromConfig, targetRef } from './targets'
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
  const [selectedId, setSelectedId] = useState('')
  const [invalid, setInvalid] = useState('')
  const [menu, setMenu] = useState<HTMLElement | null>(null)
  useEffect(() => setInvalid(''), [settings])
  const saved = useDataManagerEntries(database.teamOptResults)
    .filter(([, result]) => result.teamId === teamId)
    .sort(([, a], [, b]) => b.timestamp - a.timestamp)
  const [savedId, result] =
    saved.find(([id]) => id === selectedId) ?? saved[0] ?? []

  // A run that has not reported anything yet leaves the saved result in place.
  const live = run && (run.running || run.progress) ? run : undefined
  const progress = live ? live.progress : result
  const config = live ? live.config : result?.config

  function start(resume: boolean) {
    const config = resume
      ? result?.config
      : searchConfig(database, teamId, settings)
    if (!config) {
      setInvalid(t('teamOptimizer.invalidSettings'))
      return
    }
    setInvalid('')
    setSelectedId('')
    teamSearchStore.start({
      database,
      teamId,
      config,
      threads,
      ...(resume &&
        savedId &&
        result?.best && {
          start: result.best.assignment,
          resume: { resultId: savedId, elapsedMs: result.elapsedMs },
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
        {!running && !otherRunning && result?.status === 'stopped' && (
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
      {run?.error && (
        <Alert severity="error">
          <SearchError error={run.error} teamId={teamId} />
        </Alert>
      )}
      {run &&
        !running &&
        !run.error &&
        !run.progress?.best &&
        run.progress?.status !== 'proven' && (
          <Alert severity="info">{t('teamOptimizer.stoppedEarly')}</Alert>
        )}
      {(running || progress) && (
        <ProgressCard run={live} progress={progress}>
          {!running && !!saved.length && (
            <Box display="flex" gap={1} alignItems="center">
              <TextField
                select
                fullWidth
                size="small"
                label={t('teamOptimizer.history')}
                value={savedId ?? ''}
                onChange={(e) => {
                  const chosen = saved.find(([id]) => id === e.target.value)
                  if (!chosen) return
                  const [id, { config }] = chosen
                  setSelectedId(id)
                  teamSearchStore.dismiss()
                  // the form shows what the chosen search looked for
                  const form = settingsFromConfig(database, teamId, config)
                  if (form) onSettings(form)
                }}
              >
                {saved.map(([id, { timestamp, config }]) => (
                  <MenuItem key={id} value={id}>
                    {new Date(timestamp).toLocaleString()} —{' '}
                    <Target teamId={teamId} target={config.objective} />
                  </MenuItem>
                ))}
              </TextField>
              <IconButton
                color="error"
                title={t('teamOptimizer.deleteRun')}
                onClick={() => {
                  if (!savedId) return
                  teamSearchStore.dismiss()
                  database.teamOptResults.remove(savedId)
                  setSelectedId('')
                }}
              >
                <DeleteForeverIcon />
              </IconButton>
            </Box>
          )}
        </ProgressCard>
      )}
      {progress?.best && config && (
        <ResultCard
          teamId={teamId}
          best={progress.best}
          config={config}
          proven={progress.status === 'proven'}
        />
      )}
    </>
  )
}

function SearchError({ error, teamId }: { error: Error; teamId: string }) {
  const { t } = useTranslation('page_team')
  if (!(error instanceof TeamTargetValueError)) return <>{error.message}</>
  return (
    <>
      <Target teamId={teamId} target={error.target} />:{' '}
      {t('teamOptimizer.noValue')}
    </>
  )
}

/** A target of a search, by name if the team still has it. */
function Target({
  teamId,
  target,
}: {
  teamId: string
  target: TeamTargetSpec
}) {
  const database = useDatabase()
  const ref = targetRef(database, teamId, target)
  if (ref) return <TargetLabel target={ref} />
  return (
    <span>
      {'expression' in target ? target.expression : target.customTarget}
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
  progress,
  children,
}: {
  run: TeamSearchRun | undefined
  progress: Pick<TeamSearchProgress, 'status' | 'best' | 'limit'> | undefined
  children: React.ReactNode
}) {
  const { t } = useTranslation('page_team')
  const running = !!run?.running
  const best = progress?.best?.value.objective
  const limit = progress?.limit
  const status = running
    ? run.stopping
      ? 'stopping'
      : progress
        ? 'searching'
        : 'preparing'
    : run?.error
      ? 'failed'
      : progress?.status === 'proven' && best === undefined
        ? 'noTeam'
        : (progress?.status ?? 'stopped')
  return (
    <CardThemed bgt="light">
      {/* How much is left cannot be known, so there is no percentage. */}
      {running && <LinearProgress />}
      <CardContent sx={{ display: 'flex', flexDirection: 'column', gap: 1 }}>
        <Typography>
          <strong>{t(`teamOptimizer.status.${status}`)}</strong>{' '}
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
