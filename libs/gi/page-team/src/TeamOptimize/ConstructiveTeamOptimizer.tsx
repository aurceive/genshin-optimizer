import {
  useDataManagerEntries,
  useDataManagerValues,
} from '@genshin-optimizer/common/database-ui'
import { CardThemed } from '@genshin-optimizer/common/ui'
import { allArtifactSlotKeys } from '@genshin-optimizer/gi/consts'
import type { TeamRegionCheckpoint } from '@genshin-optimizer/gi/db'
import { useDatabase, useTeam } from '@genshin-optimizer/gi/db-ui'
import {
  ArtifactCardNano,
  evaluateCurrentTeamTarget,
  exportTeamProblem,
  type RegionSearchEvent,
  runPersistedConstructiveTeamSearch,
  runTeamSearchInWorkers,
  type TeamSearchStarts,
  type TeamTargetSpec,
  teamProblemFileName,
  useNumWorkers,
} from '@genshin-optimizer/gi/ui'
import AddIcon from '@mui/icons-material/Add'
import CloseIcon from '@mui/icons-material/Close'
import DeleteForeverIcon from '@mui/icons-material/DeleteForever'
import DownloadIcon from '@mui/icons-material/Download'
import PlayArrowIcon from '@mui/icons-material/PlayArrow'
import TrendingUpIcon from '@mui/icons-material/TrendingUp'
import {
  Alert,
  Box,
  Button,
  ButtonGroup,
  CardContent,
  Divider,
  Grid,
  IconButton,
  LinearProgress,
  MenuItem,
  TextField,
  Typography,
} from '@mui/material'
import { memo, useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import CurrentTeamCardBase from './CurrentTeamCard'
import TeamTargetsCardBase from './TeamTargetsCard'

// Progress arrives several times a second, and these cards calculate whole
// teams: they must not render again unless their own data changes.
const CurrentTeamCard = memo(CurrentTeamCardBase)
const TeamTargetsCard = memo(TeamTargetsCardBase)

type ConstraintRow = { value: string; minimum: string }

/**
 * Team optimizer page in the layout of the single optimizer: current builds
 * and settings on top, controls and progress in the middle, results below.
 */
export default function ConstructiveTeamOptimizer({
  teamId,
}: {
  teamId: string
}) {
  const database = useDatabase()
  const team = useTeam(teamId)
  const { t } = useTranslation('page_team')
  // The team object does not change when a member's targets are edited.
  const teamChars = useDataManagerValues(database.teamChars)
  const options = useMemo(() => {
    const memberOptions = (team?.loadoutData ?? []).flatMap((loadout) => {
      const member = loadout && database.teamChars.get(loadout.teamCharId)
      if (!member || !loadout) return []
      return member.customMultiTargets.map(({ name }) => {
        const target: TeamTargetSpec = {
          teamCharId: loadout.teamCharId,
          customTarget: name,
        }
        return {
          target,
          value: JSON.stringify(target),
          label: `${member.key}: ${name}`,
        }
      })
    })
    const teamOptions = (team?.teamTargets ?? []).map(
      ({ name, expression }) => {
        const target: TeamTargetSpec = { expression }
        return {
          target,
          value: JSON.stringify(target),
          label: `${t('constructiveTeamOptimizer.teamTargetLabel')}: ${name}`,
        }
      }
    )
    return [...teamOptions, ...memberOptions].filter(
      (item, index, items) =>
        items.findIndex((other) => other.value === item.value) === index
    )
  }, [database, t, team, teamChars])
  const [objective, setObjective] = useState('')
  const [constraints, setConstraints] = useState<ConstraintRow[]>([])
  const [budget, setBudget] = useState('2000')
  const [runBudget, setRunBudget] = useState(0)
  const [runConfig, setRunConfig] = useState<TeamRegionCheckpoint['config']>()
  const [event, setEvent] = useState<RegionSearchEvent & { runId: string }>()
  const [selectedRunId, setSelectedRunId] = useState('')
  const [error, setError] = useState('')
  const [running, setRunning] = useState(false)
  const [starts, setStarts] = useState<TeamSearchStarts>()
  const [threads] = useNumWorkers()
  const abort = useRef<AbortController>()
  const mounted = useRef(true)
  // Saved searches from earlier versions were never removed; bring them
  // within the storage budget so the rest of the database can still save.
  useEffect(() => {
    database.teamOptimizerCheckpoints.prune()
  }, [database])
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
      abort.current?.abort()
    }
  }, [])
  const savedRuns = useDataManagerEntries(database.teamOptimizerCheckpoints)
    .filter(
      (entry): entry is [string, TeamRegionCheckpoint] =>
        entry[1].teamId === teamId && entry[1].version === 6
    )
    .sort((a, b) => b[1].timestamp - a[1].timestamp)
  const saved = savedRuns.find(([id]) => id === selectedRunId) ?? savedRuns[0]
  const state = event?.state ?? (running ? undefined : saved?.[1].state)
  const status = running ? 'running' : (event?.reason ?? saved?.[1].status)
  // settings of the run whose state is shown
  const shownConfig = event || running ? runConfig : saved?.[1].config

  /** The settings as search inputs, or undefined when they are incomplete. */
  function settings() {
    const selectedObjective = options.find((item) => item.value === objective)
    const rows = constraints.map(({ value, minimum }) => ({
      target: options.find((item) => item.value === value)?.target,
      minimum: Number(minimum),
      filled: !!minimum.trim(),
    }))
    if (
      !selectedObjective ||
      rows.some(
        ({ target, minimum, filled }) =>
          !target || !filled || !Number.isFinite(minimum)
      )
    )
      return undefined
    return {
      objective: selectedObjective.target,
      constraints: rows.map(({ target, minimum }) => ({
        target: target!,
        minimum,
      })),
    }
  }

  async function run(resume: boolean) {
    const savedRun = resume ? saved : undefined
    const maxRegions = Number(budget)
    const config = savedRun?.[1].config ?? settings()
    if (!Number.isSafeInteger(maxRegions) || maxRegions <= 0 || !config) {
      setError(t('constructiveTeamOptimizer.invalidSettings'))
      return
    }
    const controller = new AbortController()
    abort.current = controller
    setRunning(true)
    setRunBudget(maxRegions)
    setRunConfig(config)
    setError('')
    setEvent(undefined)
    setStarts(undefined)
    try {
      for await (const update of runPersistedConstructiveTeamSearch(
        database,
        teamId,
        config.objective,
        config.constraints,
        {
          maxRegions,
          progressEvery: 100,
          signal: controller.signal,
          resumeId: savedRun?.[0],
          search: (db, id, target, limits, searchOptions) =>
            runTeamSearchInWorkers(db, id, target, limits, {
              ...searchOptions,
              threads,
              onStarts: (update) => {
                if (mounted.current) setStarts(update)
              },
            }),
        }
      )) {
        if (mounted.current) {
          setSelectedRunId(update.runId)
          setEvent(update)
        }
      }
    } catch (failure) {
      if (mounted.current)
        setError(failure instanceof Error ? failure.message : String(failure))
    } finally {
      if (mounted.current) setRunning(false)
      abort.current = undefined
    }
  }

  function exportProblem() {
    const config = settings()
    if (!config) {
      setError(t('constructiveTeamOptimizer.invalidSettings'))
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
      setError('')
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure))
    }
  }

  // A target may have been renamed or deleted since it was selected.
  const existing = (value: string) =>
    options.some((item) => item.value === value) ? value : ''
  const label = (target: TeamTargetSpec) =>
    options.find((item) => item.value === JSON.stringify(target))?.label ??
    ('expression' in target ? target.expression : target.customTarget)

  return (
    <Box display="flex" flexDirection="column" gap={1} p={1}>
      <Alert severity="warning">{t('constructiveTeamOptimizer.notice')}</Alert>

      {/* Top: current builds and settings */}
      <CurrentTeamCard teamId={teamId} disabled={running} />
      <Grid container spacing={1}>
        <Grid item xs={12} md={6}>
          <TeamTargetsCard teamId={teamId} disabled={running} />
        </Grid>
        <Grid item xs={12} md={6}>
          <CardThemed bgt="light">
            <CardContent>
              <Typography sx={{ fontWeight: 'bold' }}>
                {t('constructiveTeamOptimizer.settings')}
              </Typography>
            </CardContent>
            <Divider />
            <CardContent
              sx={{ display: 'flex', flexDirection: 'column', gap: 1 }}
            >
              <TextField
                select
                size="small"
                label={t('teamOptimizer.objective')}
                value={existing(objective)}
                onChange={(e) => setObjective(e.target.value)}
                disabled={running}
              >
                <MenuItem value="" disabled>
                  {t('teamOptimizer.selectObjective')}
                </MenuItem>
                {options.map(({ value, label }) => (
                  <MenuItem key={value} value={value}>
                    {label}
                  </MenuItem>
                ))}
              </TextField>
              {constraints.map((row, index) => (
                // biome-ignore lint/suspicious/noArrayIndexKey: rows have no identity besides their position
                <Box key={index} display="flex" gap={1} alignItems="center">
                  <TextField
                    select
                    size="small"
                    label={t('constructiveTeamOptimizer.constraint')}
                    value={existing(row.value)}
                    disabled={running}
                    sx={{ flexGrow: 1 }}
                    onChange={(e) =>
                      setConstraints(
                        constraints.map((old, i) =>
                          i === index ? { ...old, value: e.target.value } : old
                        )
                      )
                    }
                  >
                    {options.map(({ value, label }) => (
                      <MenuItem key={value} value={value}>
                        {label}
                      </MenuItem>
                    ))}
                  </TextField>
                  <TextField
                    size="small"
                    type="number"
                    label={t('teamOptimizer.minimum')}
                    value={row.minimum}
                    disabled={running}
                    sx={{ width: '10em' }}
                    onChange={(e) =>
                      setConstraints(
                        constraints.map((old, i) =>
                          i === index
                            ? { ...old, minimum: e.target.value }
                            : old
                        )
                      )
                    }
                  />
                  <IconButton
                    color="error"
                    disabled={running}
                    onClick={() =>
                      setConstraints(constraints.filter((_, i) => i !== index))
                    }
                  >
                    <DeleteForeverIcon />
                  </IconButton>
                </Box>
              ))}
              <Button
                size="small"
                startIcon={<AddIcon />}
                disabled={running}
                onClick={() =>
                  setConstraints([...constraints, { value: '', minimum: '' }])
                }
              >
                {t('constructiveTeamOptimizer.addConstraint')}
              </Button>
              <TextField
                size="small"
                label={t('constructiveTeamOptimizer.budget')}
                value={budget}
                onChange={(e) => setBudget(e.target.value)}
                disabled={running}
                type="number"
              />
              {savedRuns.length > 0 && (
                <Box display="flex" gap={1} alignItems="center">
                  <TextField
                    select
                    fullWidth
                    size="small"
                    label={t('constructiveTeamOptimizer.savedRun')}
                    value={saved?.[0] ?? ''}
                    disabled={running}
                    onChange={(e) => {
                      setSelectedRunId(e.target.value)
                      setEvent(undefined)
                    }}
                  >
                    {savedRuns.map(([id, checkpoint]) => (
                      <MenuItem key={id} value={id}>
                        {new Date(checkpoint.timestamp).toLocaleString()} —{' '}
                        {label(checkpoint.config.objective)} (
                        {t(
                          `constructiveTeamOptimizer.statuses.${checkpoint.status}`
                        )}
                        ,{' '}
                        {Math.ceil(
                          database.teamOptimizerCheckpoints.storedSize(id) /
                            1024
                        )}{' '}
                        KB)
                      </MenuItem>
                    ))}
                  </TextField>
                  <IconButton
                    color="error"
                    title={t('constructiveTeamOptimizer.deleteRun')}
                    disabled={running || !saved}
                    onClick={() => {
                      if (!saved) return
                      database.teamOptimizerCheckpoints.remove(saved[0])
                      setSelectedRunId('')
                      setEvent(undefined)
                    }}
                  >
                    <DeleteForeverIcon />
                  </IconButton>
                </Box>
              )}
            </CardContent>
          </CardThemed>
        </Grid>
      </Grid>

      {/* Middle: controls and progress */}
      <ButtonGroup>
        <Button
          color={running ? 'error' : 'success'}
          startIcon={running ? <CloseIcon /> : <TrendingUpIcon />}
          onClick={
            running ? () => abort.current?.abort() : () => void run(false)
          }
        >
          {running
            ? t('teamOptimizer.stop')
            : t('constructiveTeamOptimizer.start')}
        </Button>
        <Button
          startIcon={<PlayArrowIcon />}
          disabled={running || !saved || !saved[1].state.frontier.length}
          onClick={() => void run(true)}
        >
          {t('constructiveTeamOptimizer.resume')}
        </Button>
        <Button
          color="info"
          startIcon={<DownloadIcon />}
          disabled={running}
          onClick={exportProblem}
        >
          {t('constructiveTeamOptimizer.exportProblem')}
        </Button>
      </ButtonGroup>
      <ProgressCard
        state={state}
        status={status}
        running={running}
        runBudget={runBudget}
        starts={starts}
      />
      {error && <Alert severity="error">{error}</Alert>}
      {!running && !event && saved?.[1].status === 'failed' && (
        <Alert severity="error">{saved[1].failureMessage}</Alert>
      )}

      {/* Bottom: results */}
      {state?.best && (
        <ResultCard
          teamId={teamId}
          best={state.best}
          objective={shownConfig?.objective}
          constraintLabels={(shownConfig?.constraints ?? []).map(
            ({ target, minimum }) => `${label(target)} ≥ ${minimum}`
          )}
        />
      )}
      {state && !state.best && (
        <Typography>{t('constructiveTeamOptimizer.noSolution')}</Typography>
      )}
    </Box>
  )
}

function ProgressCard({
  state,
  status,
  running,
  runBudget,
  starts,
}: {
  state: RegionSearchEvent['state'] | undefined
  status: string | undefined
  running: boolean
  runBudget: number
  starts: TeamSearchStarts | undefined
}) {
  const { t } = useTranslation('page_team')
  const accounting = state?.accounting
  const total = accounting ? BigInt(accounting.total) : BigInt(0)
  const basisPoints =
    accounting && total > BigInt(0)
      ? ((total - BigInt(accounting.remaining)) * BigInt(10000)) / total
      : undefined
  const progress =
    running && runBudget && state
      ? Math.min(100, (100 * state.counts.regions) / runBudget)
      : status === 'exhausted' || status === 'budget'
        ? 100
        : undefined
  return (
    <CardThemed bgt="light">
      <CardContent sx={{ display: 'flex', flexDirection: 'column', gap: 1 }}>
        <LinearProgress
          variant={running && !state ? 'indeterminate' : 'determinate'}
          value={progress ?? 0}
          color={status === 'exhausted' ? 'success' : 'primary'}
        />
        {!state ? (
          <Typography color="text.secondary">
            {!running
              ? t('constructiveTeamOptimizer.noRun')
              : !starts?.prepared
                ? t('constructiveTeamOptimizer.preparing')
                : `${t('constructiveTeamOptimizer.starts', {
                    count: starts.finished,
                    agreement: starts.agreement,
                  })} ${
                    starts.best?.feasible
                      ? t('constructiveTeamOptimizer.startsBest', {
                          value: starts.best.objective.toLocaleString(),
                        })
                      : t('constructiveTeamOptimizer.noSolution')
                  }`}
          </Typography>
        ) : (
          <>
            <Typography>
              {t('teamOptimizer.status')}:{' '}
              {t(`constructiveTeamOptimizer.statuses.${status ?? 'running'}`)};{' '}
              {t('constructiveTeamOptimizer.regions')}: {state.counts.regions}
              {running && runBudget ? ` / ${runBudget}` : ''};{' '}
              {t('teamOptimizer.verified')}: {state.counts.verified};{' '}
              {t('teamOptimizer.infeasible')}: {state.counts.infeasible}
            </Typography>
            {accounting && (
              <Typography variant="body2" color="text.secondary">
                {t('constructiveTeamOptimizer.cartesianNotice')}{' '}
                {basisPoints !== undefined &&
                  `${basisPoints / BigInt(100)}.${(basisPoints % BigInt(100))
                    .toString()
                    .padStart(2, '0')}% - `}
                {t('constructiveTeamOptimizer.checked')}: {accounting.checked};{' '}
                {t('constructiveTeamOptimizer.excluded')}: {accounting.excluded}
                ; {t('constructiveTeamOptimizer.remaining')}:{' '}
                {accounting.remaining}; {t('constructiveTeamOptimizer.total')}:{' '}
                {accounting.total}
              </Typography>
            )}
          </>
        )}
      </CardContent>
    </CardThemed>
  )
}

/** Every progress event is a new object, so compare the contents. */
const ResultCard = memo(
  ResultCardBase,
  (before, after) => JSON.stringify(before) === JSON.stringify(after)
)

function ResultCardBase({
  teamId,
  best,
  objective,
  constraintLabels,
}: {
  teamId: string
  best: NonNullable<RegionSearchEvent['state']['best']>
  objective: TeamTargetSpec | undefined
  constraintLabels: string[]
}) {
  const database = useDatabase()
  const team = useTeam(teamId)
  const teamChars = useDataManagerValues(database.teamChars)
  const { t } = useTranslation('page_team')
  const current = useMemo(() => {
    if (!objective) return undefined
    try {
      return evaluateCurrentTeamTarget(database, teamId, objective)
    } catch {
      return undefined
    }
  }, [database, objective, team, teamChars, teamId])
  const currentIds = useMemo(
    () =>
      Object.fromEntries(
        (team?.loadoutData ?? []).flatMap((loadout) =>
          loadout
            ? [
                [
                  loadout.teamCharId,
                  Object.values(
                    database.teams.getLoadoutArtifactIds(loadout)
                  ) as (string | undefined)[],
                ],
              ]
            : []
        )
      ),
    [database, team]
  )
  const delta =
    current !== undefined && current !== 0
      ? best.evaluation.objective / current - 1
      : undefined
  return (
    <CardThemed bgt="light">
      <CardContent>
        <Typography sx={{ fontWeight: 'bold' }}>
          {t('constructiveTeamOptimizer.result.title')}
        </Typography>
        <Typography>
          {t('teamOptimizer.score')}:{' '}
          <strong>{best.evaluation.objective.toLocaleString()}</strong>
          {current !== undefined && (
            <>
              {' '}
              ({t('constructiveTeamOptimizer.result.current')}:{' '}
              {current.toLocaleString()}
              {delta !== undefined &&
                `, ${delta >= 0 ? '+' : ''}${(delta * 100).toFixed(2)}%`}
              )
            </>
          )}
        </Typography>
        {best.evaluation.constraints.map((value, i) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: constraints are positional
          <Typography key={i} variant="body2">
            {constraintLabels[i] ?? `#${i + 1}`}: {value}
          </Typography>
        ))}
        <Alert severity="info" sx={{ mt: 1 }}>
          {t('constructiveTeamOptimizer.snapshotNotice')}
        </Alert>
        {Object.values(best.assignment)
          .flat()
          .some((id) => !database.arts.get(id)) && (
          <Alert severity="error" sx={{ mt: 1 }}>
            {t('teamOptimizer.missingArtifacts')}
          </Alert>
        )}
      </CardContent>
      <Divider />
      <CardContent sx={{ display: 'flex', flexDirection: 'column', gap: 1 }}>
        {Object.entries(best.assignment).map(([id, artifacts]) => {
          const unchanged = artifacts.filter((art) =>
            currentIds[id]?.includes(art)
          ).length
          return (
            <Box key={id}>
              <Typography>
                {database.teamChars.get(id)?.key ?? id}{' '}
                <Typography component="span" color="text.secondary">
                  (
                  {t('constructiveTeamOptimizer.result.unchanged', {
                    count: unchanged,
                  })}
                  )
                </Typography>
              </Typography>
              <Grid container spacing={1}>
                {allArtifactSlotKeys.map((slot, index) => (
                  <Grid item xs={2.4} key={slot}>
                    <ArtifactCardNano
                      artifactId={artifacts[index]}
                      slotKey={slot}
                      showLocation
                    />
                  </Grid>
                ))}
              </Grid>
            </Box>
          )
        })}
      </CardContent>
    </CardThemed>
  )
}
