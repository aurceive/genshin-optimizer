import { useDataManagerValues } from '@genshin-optimizer/common/database-ui'
import { CardThemed } from '@genshin-optimizer/common/ui'
import type { TeamMultiTarget } from '@genshin-optimizer/gi/db'
import { useDatabase, useTeam } from '@genshin-optimizer/gi/db-ui'
import {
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
  TextField,
  Typography,
} from '@mui/material'
import { useMemo } from 'react'
import { useTranslation } from 'react-i18next'

const functionSnippets = [
  'threshold(x, t, pass, fail)',
  'min(a, b)',
  'max(a, b)',
  'clamp(lo, hi, x)',
  'avg(a, b)',
  'sum_fraction(a, b)',
]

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
  return (
    <CardThemed bgt="light">
      <CardContent sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
        <Typography sx={{ fontWeight: 'bold', flexGrow: 1 }}>
          {t('constructiveTeamOptimizer.teamTargets.title')}
        </Typography>
        <Button
          size="small"
          startIcon={<AddIcon />}
          disabled={disabled}
          onClick={() =>
            save([
              ...targets,
              {
                name: `${t('constructiveTeamOptimizer.teamTargets.newName')} ${targets.length + 1}`,
                expression: members[0]?.targets[0]
                  ? `[${members[0].characterKey}: ${members[0].targets[0]}]`
                  : '1',
              },
            ])
          }
        >
          {t('constructiveTeamOptimizer.teamTargets.add')}
        </Button>
      </CardContent>
      <Divider />
      <CardContent sx={{ display: 'flex', flexDirection: 'column', gap: 1 }}>
        <Typography variant="caption" color="text.secondary">
          {t('constructiveTeamOptimizer.teamTargets.help')}
        </Typography>
        {!targets.length && (
          <Typography color="text.secondary">
            {t('constructiveTeamOptimizer.teamTargets.empty')}
          </Typography>
        )}
        {targets.map((target, index) => (
          <TeamTargetRow
            // biome-ignore lint/suspicious/noArrayIndexKey: names may repeat while editing
            key={index}
            teamId={teamId}
            target={target}
            members={members}
            disabled={disabled}
            onChange={(next) =>
              save(targets.map((old, i) => (i === index ? next : old)))
            }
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
  const team = useTeam(teamId)
  const teamChars = useDataManagerValues(database.teamChars)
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
    // the value depends on the builds and targets of every member
  }, [database, target.expression, team, teamChars, teamId])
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
        <TextField
          size="small"
          label={t('constructiveTeamOptimizer.teamTargets.name')}
          value={target.name}
          disabled={disabled}
          onChange={(e) => onChange({ ...target, name: e.target.value })}
          sx={{ flexGrow: 1 }}
        />
        <IconButton color="error" disabled={disabled} onClick={onDelete}>
          <DeleteForeverIcon />
        </IconButton>
      </Box>
      <TextField
        size="small"
        multiline
        label={t('constructiveTeamOptimizer.teamTargets.expression')}
        value={target.expression}
        disabled={disabled}
        onChange={(e) => onChange({ ...target, expression: e.target.value })}
        error={'error' in status}
        InputProps={{ sx: { fontFamily: 'monospace' } }}
      />
      {'error' in status ? (
        <Alert severity="error">{status.error}</Alert>
      ) : (
        <Typography variant="body2">
          {t('constructiveTeamOptimizer.teamTargets.value')}:{' '}
          <strong>{status.value?.toLocaleString()}</strong>
        </Typography>
      )}
      <Box display="flex" flexWrap="wrap" gap={0.5}>
        {members.flatMap(({ characterKey, targets }) =>
          targets.map((name) => (
            <Chip
              key={`${characterKey}:${name}`}
              size="small"
              label={`${characterKey}: ${name}`}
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
