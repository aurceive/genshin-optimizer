import {
  useDataManagerEntries,
  useDataManagerValues,
} from '@genshin-optimizer/common/database-ui'
import { CardThemed, ModalWrapper, SqBadge } from '@genshin-optimizer/common/ui'
import {
  allArtifactSlotKeys,
  charKeyToLocCharKey,
} from '@genshin-optimizer/gi/consts'
import type { LoadoutDatum, TeamTargetSpec } from '@genshin-optimizer/gi/db'
import { useDatabase, useDBMeta, useTeam } from '@genshin-optimizer/gi/db-ui'
import {
  ArtifactCardTile,
  ArtifactSetBadges,
  artifactOverride,
  CharacterName,
  currentAssignment,
  DataContext,
  evaluateCurrentTeamTarget,
  FieldDisplayList,
  FormulaDataWrapper,
  getTeamDataCalc,
  LocationName,
  NodeFieldDisplay,
  type TeamAssignment,
  type TeamSearchProgress,
  WeaponCardTile,
} from '@genshin-optimizer/gi/ui'
import CheckroomIcon from '@mui/icons-material/Checkroom'
import SaveIcon from '@mui/icons-material/Save'
import {
  Alert,
  Box,
  Button,
  CardContent,
  Checkbox,
  Divider,
  FormControlLabel,
  Grid,
  TextField,
  Typography,
} from '@mui/material'
import { memo, type ReactNode, useCallback, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import {
  equipChanges,
  equipTeam,
  hasAllArtifacts,
  saveTeamBuilds,
} from './applyResult'
import { formatValue } from './format'
import { assignmentAllowed } from './inputSummary'
import TargetLabel from './TargetLabel'
import { type TeamSearchConfig, targetRef } from './targets'

type ResultProps = {
  teamId: string
  best: NonNullable<TeamSearchProgress['best']>
  config: TeamSearchConfig
  proven: boolean
  /**
   * The values that the search has for the team as it is now. With them those of
   * `best` hold as well; without, all are computed here, which takes long.
   */
  current?: TeamSearchProgress['current']
  /** The team is a point of the chart instead of the best one. */
  fromCurve?: { onClose: () => void }
}

/** Every progress event is a new object, so compare the contents. */
export default memo(
  ResultCard,
  (before, after) => JSON.stringify(before) === JSON.stringify(after)
)

function ResultCard({
  teamId,
  best,
  config,
  proven,
  current: known,
  fromCurve,
}: ResultProps) {
  const { t } = useTranslation('page_team')
  const database = useDatabase()
  const team = useTeam(teamId)!
  const teamChars = useDataManagerValues(database.teamChars)
  const arts = useDataManagerValues(database.arts)
  const weapons = useDataManagerValues(database.weapons)
  const builds = useDataManagerValues(database.builds)
  const [dialog, setDialog] = useState<'save' | 'equip'>()
  const [done, setDone] = useState('')
  const current = useMemo(() => {
    if (known !== undefined) return known?.objective
    try {
      // like for like: the found builds count at the assumed level as well
      return evaluateCurrentTeamTarget(
        database,
        teamId,
        config.objective,
        undefined,
        config.assumedLevel
      )
    } catch {
      return undefined
    }
  }, [database, config, known, team, teamChars, arts, weapons, builds, teamId])
  const complete = useMemo(
    () => hasAllArtifacts(database, best.assignment),
    [database, best, arts]
  )
  const optConfigs = useDataManagerEntries(database.optConfigs)
  // the found builds with the members' data as it is now
  const { found, plotted, outdated } = useMemo(() => {
    const asSearched = {
      found: best.value,
      plotted: config.plot && best.stat,
      outdated: false,
    }
    if (!complete || known !== undefined) return asSearched
    try {
      const value = (spec: TeamTargetSpec) =>
        evaluateCurrentTeamTarget(
          database,
          teamId,
          spec,
          best.assignment,
          config.assumedLevel
        )
      const found = {
        objective: value(config.objective),
        constraints: config.constraints.map(({ target }) => value(target)),
      }
      const differs = (now: number, then: number) =>
        Math.abs(now - then) > Math.abs(then) * 1e-6 + 1e-9
      return {
        found,
        plotted: config.plot && value(config.plot),
        outdated:
          !assignmentAllowed(
            database,
            teamId,
            best.assignment,
            config.assumedLevel
          ) ||
          differs(found.objective, best.value.objective) ||
          found.constraints.some((now, i) =>
            differs(now, best.value.constraints[i])
          ),
      }
    } catch {
      // a target of the search is gone
      return { ...asSearched, outdated: true }
    }
  }, [
    database,
    best,
    config,
    complete,
    known,
    team,
    teamChars,
    optConfigs,
    arts,
    weapons,
    builds,
    teamId,
  ])
  const delta =
    current !== undefined && current !== 0
      ? found.objective / current - 1
      : undefined
  const label = (spec: TeamTargetSpec): ReactNode => {
    const ref = targetRef(database, teamId, spec)
    if (ref) return <TargetLabel target={ref} />
    return 'expression' in spec ? spec.expression : spec.customTarget
  }
  const objectiveRef = targetRef(database, teamId, config.objective)
  const buildName = `${
    objectiveRef
      ? 'teamTarget' in objectiveRef
        ? objectiveRef.teamTarget
        : objectiveRef.target
      : team.name
  } ${new Date().toLocaleDateString()}`

  return (
    <CardThemed bgt="light">
      <CardContent sx={{ display: 'flex', flexDirection: 'column', gap: 1 }}>
        <Box
          sx={{
            display: 'flex',
            gap: 1,
            alignItems: 'center',
            flexWrap: 'wrap',
          }}
        >
          <Typography variant="h6">
            {fromCurve
              ? t('teamOptimizer.curve.team')
              : proven && !outdated
                ? t('teamOptimizer.result.best')
                : t('teamOptimizer.result.bestFound')}
          </Typography>
          <SqBadge color={proven && !outdated ? 'success' : 'warning'}>
            {outdated
              ? t('teamOptimizer.result.outdated')
              : proven
                ? t('teamOptimizer.result.proven')
                : t('teamOptimizer.result.notProven')}
          </SqBadge>
          <Box
            sx={{
              flexGrow: 1,
            }}
          />
          {fromCurve && (
            <Button color="secondary" onClick={fromCurve.onClose}>
              {t('teamOptimizer.curve.back')}
            </Button>
          )}
          <Button
            color="info"
            startIcon={<SaveIcon />}
            disabled={!complete}
            onClick={() => setDialog('save')}
          >
            {t('teamOptimizer.result.save')}
          </Button>
          <Button
            color="success"
            startIcon={<CheckroomIcon />}
            disabled={!complete}
            onClick={() => setDialog('equip')}
          >
            {t('teamOptimizer.result.equip')}
          </Button>
        </Box>
        <Box
          sx={{
            display: 'flex',
            gap: 1,
            alignItems: 'baseline',
            flexWrap: 'wrap',
          }}
        >
          <Typography>{label(config.objective)}</Typography>
          <Typography variant="h5">
            <strong>{formatValue(found.objective)}</strong>
          </Typography>
          {delta !== undefined && (
            <SqBadge color={delta >= 0 ? 'success' : 'error'}>
              {delta >= 0 ? '+' : ''}
              {(delta * 100).toFixed(2)}%
            </SqBadge>
          )}
          {current !== undefined && (
            <Typography
              sx={{
                color: 'text.secondary',
              }}
            >
              {t('teamOptimizer.result.current', {
                value: formatValue(current),
              })}
            </Typography>
          )}
        </Box>
        {config.constraints.map(({ target, minimum }, i) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: constraints are positional
          <Typography key={i} variant="body2">
            {label(target)}:{' '}
            <strong>{formatValue(found.constraints[i])}</strong> (≥{' '}
            {formatValue(minimum)})
          </Typography>
        ))}
        {config.plot && plotted !== undefined && (
          <Typography variant="body2">
            {label(config.plot)}: <strong>{formatValue(plotted)}</strong>
          </Typography>
        )}
        {!!config.assumedLevel && (
          <Typography
            variant="body2"
            sx={{
              color: 'warning.main',
            }}
          >
            {t('teamOptimizer.assumedLevel.result', {
              level: config.assumedLevel,
            })}
          </Typography>
        )}
        {outdated && (
          <Alert severity="warning">
            {t('teamOptimizer.result.outdatedHint')}
          </Alert>
        )}
        {!complete && (
          <Alert severity="error">
            {t('teamOptimizer.result.missingArtifacts')}
          </Alert>
        )}
        {done && (
          <Alert severity="success" onClose={() => setDone('')}>
            {done}
          </Alert>
        )}
      </CardContent>
      <Divider />
      <CardContent>
        <FormulaDataWrapper>
          <Grid container columns={{ xs: 1, sm: 2, lg: 4 }} spacing={1}>
            {team.loadoutData.map(
              (loadout) =>
                loadout &&
                best.assignment[loadout.teamCharId] && (
                  <Grid key={loadout.teamCharId} size={1}>
                    <MemberResult
                      teamId={teamId}
                      loadout={loadout}
                      assignment={best.assignment}
                      assumedLevel={config.assumedLevel}
                    />
                  </Grid>
                )
            )}
          </Grid>
        </FormulaDataWrapper>
      </CardContent>
      {dialog === 'save' && (
        <SaveDialog
          defaultName={buildName}
          onClose={() => setDialog(undefined)}
          onSave={(name, select) => {
            saveTeamBuilds(database, teamId, best.assignment, name, select)
            setDone(t('teamOptimizer.result.saved', { name }))
          }}
        />
      )}
      {dialog === 'equip' && (
        <EquipDialog
          teamId={teamId}
          assignment={best.assignment}
          onClose={() => setDialog(undefined)}
          onEquip={(select, keep) => {
            if (keep) saveCurrentBuilds()
            equipTeam(database, teamId, best.assignment, select)
            setDone(t('teamOptimizer.result.equipped'))
          }}
        />
      )}
    </CardThemed>
  )

  /** Keeps what the members wear now as builds, before it is replaced. */
  function saveCurrentBuilds() {
    for (const loadout of team.loadoutData) {
      const teamChar = loadout && database.teamChars.get(loadout.teamCharId)
      const character = teamChar && database.chars.get(teamChar.key)
      if (!loadout || !teamChar || !character) continue
      database.builds.new({
        characterKey: teamChar.key,
        name: t('teamOptimizer.result.previousName', {
          date: new Date().toLocaleDateString(),
        }),
        artifactIds: { ...character.equippedArtifacts },
        weaponId: character.equippedWeapon,
        srcTeamCharId: loadout.teamCharId,
      })
    }
  }
}

/** One member's new build against the one the team uses now. */
function MemberResult({
  teamId,
  loadout,
  assignment,
  assumedLevel,
}: {
  teamId: string
  loadout: LoadoutDatum
  assignment: TeamAssignment
  assumedLevel: number | undefined
}) {
  const { t } = useTranslation('page_team')
  const database = useDatabase()
  const { gender } = useDBMeta()
  const arts = useDataManagerValues(database.arts)
  const { teamCharId } = loadout
  const ids = assignment[teamCharId]
  const teamChar = database.teamChars.get(teamCharId)!
  const characterKey = teamChar.key
  const currentIds = database.teams.getLoadoutArtifactIds(loadout)
  const artifacts = useMemo(
    () => ids.map((id) => database.arts.get(id)),
    [database, ids, arts]
  )
  // also follows the weapons, which the weapon tile shows
  const data = useMemberData(teamId, teamCharId, assignment, assumedLevel)

  const added = allArtifactSlotKeys.filter(
    (slot, i) => currentIds[slot] !== ids[i]
  ).length
  const ownLocation = charKeyToLocCharKey(characterKey)
  const weapon = database.teams.getLoadoutWeapon(loadout)

  return (
    <CardThemed sx={{ height: '100%' }}>
      <CardContent sx={{ display: 'flex', flexDirection: 'column', gap: 1 }}>
        <Box
          sx={{
            display: 'flex',
            gap: 1,
            alignItems: 'baseline',
            flexWrap: 'wrap',
          }}
        >
          <Typography sx={{ fontWeight: 'bold' }}>
            <CharacterName characterKey={characterKey} gender={gender} />
          </Typography>
          <Typography
            variant="body2"
            sx={{
              color: 'text.secondary',
            }}
          >
            {t('teamOptimizer.result.changed', { count: added })}
          </Typography>
        </Box>
        {/* the weapon and then the artifacts, in two rows of three */}
        <Grid container columns={3} spacing={0.5}>
          <Grid size={1}>
            <WeaponCardTile weapon={weapon} ownLocation={ownLocation} />
          </Grid>
          {allArtifactSlotKeys.map((slot, i) => (
            <Grid key={slot} size={1}>
              <ArtifactCardTile
                artifactId={ids[i]}
                slotKey={slot}
                ownLocation={ownLocation}
                highlight={currentIds[slot] !== ids[i]}
                mainStatAssumptionLevel={assumedLevel}
              />
            </Grid>
          ))}
        </Grid>
        <Box
          sx={{
            display: 'flex',
            flexDirection: 'column',
            gap: 0.5,
          }}
        >
          <ArtifactSetBadges artifacts={artifacts} />
        </Box>
      </CardContent>
      <MemberStats data={data} targets={teamChar.customMultiTargets.length} />
    </CardThemed>
  )
}

/** The member's stats with the new builds of the whole team, and as now. */
function useMemberData(
  teamId: string,
  teamCharId: string,
  assignment: TeamAssignment,
  assumedLevel: number | undefined
) {
  const database = useDatabase()
  const { gender } = useDBMeta()
  const team = useTeam(teamId)
  const teamChars = useDataManagerValues(database.teamChars)
  const arts = useDataManagerValues(database.arts)
  const weapons = useDataManagerValues(database.weapons)
  const builds = useDataManagerValues(database.builds)
  const characterKey = database.teamChars.get(teamCharId)?.key
  // every member changes: team buffs depend on the others' builds
  const calculate = useCallback(
    (assignment: TeamAssignment) =>
      getTeamDataCalc(
        database,
        teamId,
        gender,
        teamCharId,
        0,
        artifactOverride(database, assignment, assumedLevel)
      ),
    [
      database,
      gender,
      teamId,
      teamCharId,
      assumedLevel,
      team,
      teamChars,
      arts,
      weapons,
      builds,
    ]
  )
  // stays while a search finds one team after another
  const compareData = useMemo(
    () =>
      characterKey &&
      calculate(currentAssignment(database, teamId))?.[characterKey]?.target,
    [calculate, characterKey, database, teamId]
  )
  return useMemo(() => {
    const teamData = calculate(assignment)
    const data = characterKey && teamData?.[characterKey]?.target
    return teamData && data
      ? { data, teamData, compareData: compareData || undefined }
      : undefined
  }, [calculate, characterKey, assignment, compareData])
}

function MemberStats({
  data,
  targets,
}: {
  data: ReturnType<typeof useMemberData>
  targets: number
}) {
  if (!data) return null
  const display = data.data.getDisplay()
  const compare = data.compareData?.getDisplay()
  return (
    <DataContext.Provider value={data}>
      <FieldDisplayList sx={{ width: '100%', borderRadius: 0 }}>
        {Array.from({ length: targets }, (_, i) => (
          <NodeFieldDisplay
            key={`custom${i}`}
            calcRes={display['custom']?.[i]}
            compareCalcRes={compare?.['custom']?.[i]}
          />
        ))}
        {Object.entries(display['basic']).map(([key, node]) => (
          <NodeFieldDisplay
            key={key}
            calcRes={node}
            compareCalcRes={compare?.['basic']?.[key]}
          />
        ))}
      </FieldDisplayList>
    </DataContext.Provider>
  )
}

function ConfirmDialog({
  title,
  confirm,
  onClose,
  onConfirm,
  children,
}: {
  title: string
  confirm: string
  onClose: () => void
  onConfirm: () => void
  children: ReactNode
}) {
  const { t } = useTranslation('page_team')
  // the project's modals use this wrapper rather than Dialog (see #1498)
  return (
    <ModalWrapper open onClose={onClose} containerProps={{ maxWidth: 'sm' }}>
      <CardThemed>
        <CardContent>
          <Typography variant="h6">{title}</Typography>
        </CardContent>
        <Divider />
        <CardContent sx={{ display: 'flex', flexDirection: 'column', gap: 1 }}>
          {children}
          <Box
            sx={{
              display: 'flex',
              justifyContent: 'flex-end',
              gap: 1,
            }}
          >
            <Button color="secondary" onClick={onClose}>
              {t('teamOptimizer.result.cancel')}
            </Button>
            <Button
              color="success"
              onClick={() => {
                onConfirm()
                onClose()
              }}
            >
              {confirm}
            </Button>
          </Box>
        </CardContent>
      </CardThemed>
    </ModalWrapper>
  )
}

function SaveDialog({
  defaultName,
  onClose,
  onSave,
}: {
  defaultName: string
  onClose: () => void
  onSave: (name: string, select: boolean) => void
}) {
  const { t } = useTranslation('page_team')
  const [name, setName] = useState(defaultName)
  const [select, setSelect] = useState(true)
  return (
    <ConfirmDialog
      title={t('teamOptimizer.result.save')}
      confirm={t('teamOptimizer.result.save')}
      onClose={onClose}
      onConfirm={() => onSave(name.trim() || defaultName, select)}
    >
      <TextField
        autoFocus
        label={t('teamOptimizer.result.buildName')}
        value={name}
        onChange={(e) => setName(e.target.value)}
      />
      <FormControlLabel
        label={t('teamOptimizer.result.selectSaved')}
        control={
          <Checkbox
            checked={select}
            onChange={(e) => setSelect(e.target.checked)}
          />
        }
      />
    </ConfirmDialog>
  )
}

function EquipDialog({
  teamId,
  assignment,
  onClose,
  onEquip,
}: {
  teamId: string
  assignment: TeamAssignment
  onClose: () => void
  onEquip: (select: boolean, keep: boolean) => void
}) {
  const { t } = useTranslation('page_team')
  const database = useDatabase()
  const [select, setSelect] = useState(true)
  const [keep, setKeep] = useState(true)
  const { changed, from } = equipChanges(database, teamId, assignment)
  return (
    <ConfirmDialog
      title={t('teamOptimizer.result.equip')}
      confirm={t('teamOptimizer.result.equip')}
      onClose={onClose}
      onConfirm={() => onEquip(select, keep)}
    >
      <Typography>
        {t('teamOptimizer.result.equipDescription', { count: changed })}
      </Typography>
      {!!from.length && (
        <Box
          sx={{
            display: 'flex',
            gap: 2,
            flexWrap: 'wrap',
          }}
        >
          <Typography>{t('teamOptimizer.result.takenFrom')}</Typography>
          {from.map((location) => (
            <LocationName key={location} location={location} />
          ))}
        </Box>
      )}
      <FormControlLabel
        label={t('teamOptimizer.result.keepCurrent')}
        control={
          <Checkbox
            checked={keep}
            onChange={(e) => setKeep(e.target.checked)}
          />
        }
      />
      <FormControlLabel
        label={t('teamOptimizer.result.selectEquipped')}
        control={
          <Checkbox
            checked={select}
            onChange={(e) => setSelect(e.target.checked)}
          />
        }
      />
    </ConfirmDialog>
  )
}
