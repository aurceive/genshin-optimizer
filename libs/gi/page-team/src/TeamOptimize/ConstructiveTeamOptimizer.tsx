import { allArtifactSlotKeys } from '@genshin-optimizer/gi/consts'
import type { TeamRegionCheckpoint } from '@genshin-optimizer/gi/db'
import { useDatabase, useTeam } from '@genshin-optimizer/gi/db-ui'
import {
  ArtifactCardNano,
  type RegionSearchEvent,
  runPersistedConstructiveTeamSearch,
} from '@genshin-optimizer/gi/ui'
import {
  Alert,
  Box,
  Button,
  Grid,
  MenuItem,
  TextField,
  Typography,
} from '@mui/material'
import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'

export default function ConstructiveTeamOptimizer({
  teamId,
}: {
  teamId: string
}) {
  const database = useDatabase()
  const team = useTeam(teamId)
  const { t } = useTranslation('page_team')
  const targets = (team?.loadoutData ?? [])
    .flatMap((loadout) => {
      const member = loadout && database.teamChars.get(loadout.teamCharId)
      if (!member || !loadout) return []
      return member.customMultiTargets.map(({ name }) => {
        const target = { teamCharId: loadout.teamCharId, customTarget: name }
        return {
          target,
          value: JSON.stringify(target),
          label: `${member.key}: ${name}`,
        }
      })
    })
    .filter(
      (item, index, items) =>
        items.findIndex((other) => other.value === item.value) === index
    )
  const [objective, setObjective] = useState('')
  const [constraint, setConstraint] = useState('')
  const [minimum, setMinimum] = useState('')
  const [budget, setBudget] = useState('2000')
  const [algorithm, setAlgorithm] = useState<TeamRegionCheckpoint['algorithm']>(
    'constructive-regions-v2'
  )
  const [event, setEvent] = useState<RegionSearchEvent & { runId: string }>()
  const [selectedRunId, setSelectedRunId] = useState('')
  const [error, setError] = useState('')
  const [running, setRunning] = useState(false)
  const abort = useRef<AbortController>()
  const mounted = useRef(true)
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
      abort.current?.abort()
    }
  }, [])
  const savedRuns = database.teamOptimizerCheckpoints.entries
    .filter(
      (entry): entry is [string, TeamRegionCheckpoint] =>
        entry[1].teamId === teamId &&
        (entry[1].version === 2 ||
          entry[1].version === 3 ||
          entry[1].version === 4 ||
          entry[1].version === 5)
    )
    .sort((a, b) => b[1].timestamp - a[1].timestamp)
  const saved = savedRuns.find(([id]) => id === selectedRunId) ?? savedRuns[0]
  const state = event?.state ?? (running ? undefined : saved?.[1].state)
  const status = running ? 'running' : (event?.reason ?? saved?.[1].status)
  const accounting = state?.accounting
  const total = accounting ? BigInt(accounting.total) : BigInt(0)
  const basisPoints =
    accounting && total > BigInt(0)
      ? ((total - BigInt(accounting.remaining)) * BigInt(10000)) / total
      : undefined

  async function run(resume: boolean) {
    const savedRun = resume ? saved : undefined
    const selectedObjective = targets.find((item) => item.value === objective)
    const selectedConstraint = targets.find((item) => item.value === constraint)
    const min = Number(minimum)
    const maxRegions = Number(budget)
    if (
      !Number.isSafeInteger(maxRegions) ||
      maxRegions <= 0 ||
      (!savedRun &&
        (!selectedObjective ||
          (constraint &&
            (!selectedConstraint || !minimum.trim() || !Number.isFinite(min)))))
    ) {
      setError(t('constructiveTeamOptimizer.invalidSettings'))
      return
    }
    const runObjective =
      savedRun?.[1].config.objective ?? selectedObjective!.target
    const constraints =
      savedRun?.[1].config.constraints ??
      (selectedConstraint
        ? [{ target: selectedConstraint.target, minimum: min }]
        : [])
    const controller = new AbortController()
    abort.current = controller
    setRunning(true)
    setError('')
    setEvent(undefined)
    try {
      for await (const update of runPersistedConstructiveTeamSearch(
        database,
        teamId,
        runObjective,
        constraints,
        {
          maxRegions,
          progressEvery: 100,
          signal: controller.signal,
          resumeId: savedRun?.[0],
          ...(!savedRun && { algorithm }),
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

  return (
    <Box display="flex" flexDirection="column" gap={1} p={1}>
      <Typography variant="h6">
        {t('constructiveTeamOptimizer.title')}
      </Typography>
      <Alert severity="warning">{t('constructiveTeamOptimizer.notice')}</Alert>
      <TextField
        select
        label={t('teamOptimizer.objective')}
        value={objective}
        onChange={(e) => setObjective(e.target.value)}
        disabled={running}
      >
        <MenuItem value="" disabled>
          {t('teamOptimizer.selectObjective')}
        </MenuItem>
        {targets.map(({ value, label }) => (
          <MenuItem key={value} value={value}>
            {label}
          </MenuItem>
        ))}
      </TextField>
      <TextField
        select
        label={t('teamOptimizer.constraint')}
        value={constraint}
        onChange={(e) => setConstraint(e.target.value)}
        disabled={running}
      >
        <MenuItem value="">{t('teamOptimizer.none')}</MenuItem>
        {targets.map(({ value, label }) => (
          <MenuItem key={value} value={value}>
            {label}
          </MenuItem>
        ))}
      </TextField>
      <TextField
        label={t('teamOptimizer.minimum')}
        value={minimum}
        onChange={(e) => setMinimum(e.target.value)}
        disabled={running || !constraint}
        type="number"
      />
      <TextField
        label={t('constructiveTeamOptimizer.budget')}
        value={budget}
        onChange={(e) => setBudget(e.target.value)}
        disabled={running}
        type="number"
      />
      <TextField
        select
        label={t('constructiveTeamOptimizer.algorithm')}
        value={algorithm}
        disabled={running}
        onChange={(e) => {
          const value = e.target.value
          if (
            value === 'constructive-regions-v2' ||
            value === 'constructive-regions-v3' ||
            value === 'constructive-regions-v4'
          )
            setAlgorithm(value)
        }}
      >
        <MenuItem value="constructive-regions-v2">
          {t('constructiveTeamOptimizer.algorithmV2')}
        </MenuItem>
        <MenuItem value="constructive-regions-v3">
          {t('constructiveTeamOptimizer.algorithmV3')}
        </MenuItem>
        <MenuItem value="constructive-regions-v4">
          {t('constructiveTeamOptimizer.algorithmV4')}
        </MenuItem>
      </TextField>
      {savedRuns.length > 1 && (
        <TextField
          select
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
              {new Date(checkpoint.timestamp).toLocaleString()} -{' '}
              {checkpoint.algorithm} ({id})
            </MenuItem>
          ))}
        </TextField>
      )}
      <Box display="flex" gap={1}>
        <Button disabled={running} onClick={() => void run(false)}>
          {t('constructiveTeamOptimizer.start')}
        </Button>
        <Button
          disabled={running || !saved || !saved[1].state.frontier.length}
          onClick={() => void run(true)}
        >
          {t('constructiveTeamOptimizer.resume')}
        </Button>
        <Button disabled={!running} onClick={() => abort.current?.abort()}>
          {t('teamOptimizer.stop')}
        </Button>
      </Box>
      {error && <Alert severity="error">{error}</Alert>}
      {!running && !event && saved?.[1].status === 'failed' && (
        <Alert severity="error">{saved[1].failureMessage}</Alert>
      )}
      {state && (
        <>
          <Typography>
            {t('teamOptimizer.status')}:{' '}
            {t(`constructiveTeamOptimizer.statuses.${status ?? 'running'}`)};{' '}
            {t('constructiveTeamOptimizer.regions')}: {state.counts.regions};{' '}
            {t('teamOptimizer.verified')}: {state.counts.verified};{' '}
            {t('teamOptimizer.infeasible')}: {state.counts.infeasible}
          </Typography>
          {state.accounting && (
            <Typography>
              {t('constructiveTeamOptimizer.cartesianNotice')}{' '}
              {basisPoints !== undefined &&
                `${basisPoints / BigInt(100)}.${(basisPoints % BigInt(100))
                  .toString()
                  .padStart(2, '0')}% - `}
              {t('constructiveTeamOptimizer.checked')}:{' '}
              {state.accounting.checked};{' '}
              {t('constructiveTeamOptimizer.excluded')}:{' '}
              {state.accounting.excluded};{' '}
              {t('constructiveTeamOptimizer.remaining')}:{' '}
              {state.accounting.remaining};{' '}
              {t('constructiveTeamOptimizer.total')}: {state.accounting.total}
            </Typography>
          )}
          {!state.best && (
            <Typography>{t('constructiveTeamOptimizer.noSolution')}</Typography>
          )}
          {state.best && (
            <>
              <Alert severity="info">
                {t('constructiveTeamOptimizer.snapshotNotice')}
              </Alert>
              <Typography>
                {t('teamOptimizer.score')}: {state.best.evaluation.objective}
              </Typography>
              <Typography>
                {t('teamOptimizer.constraintValues')}:{' '}
                {state.best.evaluation.constraints.join(', ')}
              </Typography>
              {Object.values(state.best.assignment)
                .flat()
                .some((id) => !database.arts.get(id)) && (
                <Alert severity="error">
                  {t('teamOptimizer.missingArtifacts')}
                </Alert>
              )}
              {Object.entries(state.best.assignment).map(([id, artifacts]) => (
                <Box key={id}>
                  <Typography>
                    {database.teamChars.get(id)?.key ?? id}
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
              ))}
            </>
          )}
        </>
      )}
    </Box>
  )
}
