import { useDataManagerValues } from '@genshin-optimizer/common/database-ui'
import { CardThemed, TextFieldLazy } from '@genshin-optimizer/common/ui'
import type { CharacterKey } from '@genshin-optimizer/gi/consts'
import type { TeamMultiTarget } from '@genshin-optimizer/gi/db'
import { useDatabase, useDBMeta, useTeam } from '@genshin-optimizer/gi/db-ui'
import {
  CharacterName,
  evaluateCurrentTeamTarget,
  parseTeamExpression,
  teamMemberTargets,
} from '@genshin-optimizer/gi/ui'
import AddIcon from '@mui/icons-material/Add'
import DeleteForeverIcon from '@mui/icons-material/DeleteForever'
import {
  Alert,
  Box,
  Button,
  CardContent,
  Chip,
  Divider,
  IconButton,
  Typography,
} from '@mui/material'
import { useMemo } from 'react'
import { useTranslation } from 'react-i18next'
import { renameTeamTarget } from './targets'

const functionSnippets = [
  'threshold(x, t, pass, fail)',
  'min(a, b)',
  'max(a, b)',
  'clamp(lo, hi, x)',
  'avg(a, b)',
  'sum_fraction(a, b)',
]

/** `name`, or `name 2` and so on if another team target has it. */
function uniqueName(name: string, others: readonly TeamMultiTarget[]) {
  let unique = name
  for (let i = 2; others.some((other) => other.name === unique); i++)
    unique = `${name} ${i}`
  return unique
}

/**
 * Editor of team-level targets: named expressions over the members' custom
 * targets, e.g. `[Mitya: DMG*ERM] + [Odette: DMG]`.
 */
export default function TeamTargetsCard({
  teamId,
  disabled,
}: {
  teamId: string
  disabled: boolean
}) {
  const database = useDatabase()
  const team = useTeam(teamId)
  const { t } = useTranslation('page_team')
  // The team object does not change when a member's targets are edited.
  const teamChars = useDataManagerValues(database.teamChars)
  const targets = team?.teamTargets ?? []
  const members = useMemo(
    () => (team ? teamMemberTargets(database, teamId) : []),
    [database, team, teamChars, teamId]
  )
  const save = (next: TeamMultiTarget[]) =>
    database.teams.set(teamId, { teamTargets: next })
  const change = (index: number, next: TeamMultiTarget) => {
    const old = targets[index]
    const name = uniqueName(
      next.name.trim() || old.name,
      targets.filter((_, i) => i !== index)
    )
    database.teams.set(teamId, {
      teamTargets: targets.map((target, i) =>
        i === index ? { ...next, name } : target
      ),
      // the search keeps the target it had chosen
      ...(team?.teamOptimize &&
        name !== old.name && {
          teamOptimize: renameTeamTarget(team.teamOptimize, old.name, name),
        }),
    })
  }
  return (
    <CardThemed bgt="light" sx={{ height: '100%' }}>
      <CardContent sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
        <Typography sx={{ fontWeight: 'bold', flexGrow: 1 }}>
          {t('teamOptimizer.teamTargets.title')}
        </Typography>
        <Button
          size="small"
          color="info"
          startIcon={<AddIcon />}
          disabled={disabled || !members.some((m) => m.targets.length)}
          onClick={() => {
            const member = members.find((m) => m.targets.length)!
            save([
              ...targets,
              {
                name: uniqueName(
                  t('teamOptimizer.teamTargets.newName'),
                  targets
                ),
                expression: `[${member.characterKey}: ${member.targets[0]}]`,
              },
            ])
          }}
        >
          {t('teamOptimizer.teamTargets.add')}
        </Button>
      </CardContent>
      <Divider />
      <CardContent sx={{ display: 'flex', flexDirection: 'column', gap: 1 }}>
        {!targets.length && (
          <Typography variant="body2" color="text.secondary">
            {t('teamOptimizer.teamTargets.empty')}
          </Typography>
        )}
        {targets.map((target, index) => (
          <TeamTargetRow
            // biome-ignore lint/suspicious/noArrayIndexKey: targets are positional
            key={index}
            teamId={teamId}
            target={target}
            members={members}
            disabled={disabled}
            onChange={(next) => change(index, next)}
            onDelete={() => save(targets.filter((_, i) => i !== index))}
          />
        ))}
      </CardContent>
    </CardThemed>
  )
}

function TeamTargetRow({
  teamId,
  target,
  members,
  disabled,
  onChange,
  onDelete,
}: {
  teamId: string
  target: TeamMultiTarget
  members: ReturnType<typeof teamMemberTargets>
  disabled: boolean
  onChange: (target: TeamMultiTarget) => void
  onDelete: () => void
}) {
  const database = useDatabase()
  const { gender } = useDBMeta()
  const team = useTeam(teamId)
  const teamChars = useDataManagerValues(database.teamChars)
  const arts = useDataManagerValues(database.arts)
  const weapons = useDataManagerValues(database.weapons)
  const builds = useDataManagerValues(database.builds)
  const { t } = useTranslation('page_team')
  const status = useMemo(() => {
    try {
      parseTeamExpression(target.expression)
      return {
        value: evaluateCurrentTeamTarget(database, teamId, {
          expression: target.expression,
        }),
      }
    } catch (error) {
      return { error: error instanceof Error ? error.message : String(error) }
    }
    // the value depends on the builds, weapons and targets of every member
  }, [
    database,
    target.expression,
    team,
    teamChars,
    arts,
    weapons,
    builds,
    teamId,
  ])
  const insert = (text: string) =>
    onChange({
      ...target,
      expression: target.expression.trim()
        ? `${target.expression.trimEnd()} ${text}`
        : text,
    })
  return (
    <CardThemed sx={{ p: 1, display: 'flex', flexDirection: 'column', gap: 1 }}>
      <Box display="flex" gap={1} alignItems="center">
        <TextFieldLazy
          size="small"
          label={t('teamOptimizer.teamTargets.name')}
          value={target.name}
          disabled={disabled}
          onChange={(name) => onChange({ ...target, name })}
          sx={{ flexGrow: 1 }}
        />
        <IconButton
          color="error"
          disabled={disabled}
          title={t('teamOptimizer.teamTargets.remove')}
          onClick={onDelete}
        >
          <DeleteForeverIcon />
        </IconButton>
      </Box>
      <TextFieldLazy
        size="small"
        multiline
        label={t('teamOptimizer.teamTargets.expression')}
        value={target.expression}
        disabled={disabled}
        onChange={(expression) => onChange({ ...target, expression })}
        error={'error' in status}
        InputProps={{ sx: { fontFamily: 'monospace' } }}
      />
      {'error' in status ? (
        <Alert severity="error">{status.error}</Alert>
      ) : (
        <Typography variant="body2">
          {t('teamOptimizer.teamTargets.value')}:{' '}
          <strong>{status.value?.toLocaleString()}</strong>
        </Typography>
      )}
      <Typography variant="caption" color="text.secondary">
        {t('teamOptimizer.teamTargets.help')}
      </Typography>
      <Box display="flex" flexWrap="wrap" gap={0.5}>
        {members.flatMap(({ characterKey, targets }) =>
          targets.map((name) => (
            <Chip
              key={`${characterKey}:${name}`}
              size="small"
              label={
                <>
                  <CharacterName
                    characterKey={characterKey as CharacterKey}
                    gender={gender}
                  />
                  : {name}
                </>
              }
              disabled={disabled}
              onClick={() => insert(`[${characterKey}: ${name}]`)}
            />
          ))
        )}
        {functionSnippets.map((snippet) => (
          <Chip
            key={snippet}
            size="small"
            variant="outlined"
            label={snippet}
            disabled={disabled}
            onClick={() => insert(snippet)}
          />
        ))}
      </Box>
    </CardThemed>
  )
}
