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
  Box,
  Button,
  CardContent,
  Chip,
  Divider,
  IconButton,
  TextField,
  Typography,
} from '@mui/material'
import { useDeferredValue, useMemo, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import { useTranslation } from 'react-i18next'
import ImportRotationButton from './ImportRotationButton'
import { insertIntoExpression } from './insertIntoExpression'
import {
  removeRotation,
  rotationHits,
  rotationRef,
  uniqueName,
} from './rotations'
import { renameTeamTarget } from './targets'

const functionSnippets = [
  'threshold(x, t, pass, fail)',
  'min(a, b)',
  'max(a, b)',
  'clamp(lo, hi, x)',
  'avg(a, b)',
  'sum_fraction(a, b)',
  'soft_goal(x, goal)',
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
  const rotations = team?.teamRotations ?? []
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
        <ImportRotationButton teamId={teamId} disabled={disabled} />
        <Button
          size="small"
          color="info"
          startIcon={<AddIcon />}
          disabled={disabled}
          onClick={() =>
            save([
              ...targets,
              {
                name: uniqueName(
                  t('teamOptimizer.teamTargets.newName'),
                  targets
                ),
                expression: '',
              },
            ])
          }
        >
          {t('teamOptimizer.teamTargets.add')}
        </Button>
      </CardContent>
      <Divider />
      <CardContent sx={{ display: 'flex', flexDirection: 'column', gap: 1 }}>
        {!targets.length && (
          <Typography
            variant="body2"
            sx={{
              color: 'text.secondary',
            }}
          >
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
        {!!rotations.length && (
          <Box>
            <Typography variant="body2" color="text.secondary">
              {t('teamOptimizer.rotation.list')}
            </Typography>
            {rotations.map((rotation) => (
              <Box
                key={rotation.name}
                display="flex"
                gap={1}
                alignItems="center"
              >
                <Typography sx={{ flexGrow: 1, overflowWrap: 'anywhere' }}>
                  {rotation.name}
                </Typography>
                <Typography variant="body2" color="text.secondary">
                  {rotation.time !== undefined &&
                    `${t('teamOptimizer.rotation.seconds', {
                      time: rotation.time,
                    })}, `}
                  {t('teamOptimizer.rotation.hits', {
                    hits: rotationHits(rotation).toLocaleString(undefined, {
                      maximumFractionDigits: 2,
                    }),
                  })}
                </Typography>
                <IconButton
                  size="small"
                  color="error"
                  disabled={disabled}
                  title={t('teamOptimizer.rotation.remove')}
                  onClick={() =>
                    removeRotation(database, teamId, rotation.name)
                  }
                >
                  <DeleteForeverIcon />
                </IconButton>
              </Box>
            ))}
          </Box>
        )}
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
  // The text is saved when the field is left or a chip is clicked; until then
  // only its value is shown.
  const [draft, setDraft] = useState(target.expression)
  const [saved, setSaved] = useState(target.expression)
  if (saved !== target.expression) {
    setSaved(target.expression)
    setDraft(target.expression)
  }
  const field = useRef<HTMLTextAreaElement>(null)
  /** Whether the field has a cursor; until then chips go to the end. */
  const hasCursor = useRef(false)
  const expression = useDeferredValue(draft)
  const status = useMemo(() => {
    try {
      parseTeamExpression(expression)
      return {
        value: evaluateCurrentTeamTarget(database, teamId, { expression }),
      }
    } catch (error) {
      return { error: error instanceof Error ? error.message : String(error) }
    }
    // the value depends on the builds, weapons and targets of every member
  }, [database, expression, team, teamChars, arts, weapons, builds, teamId])
  const insert = (snippet: string) => {
    const { selectionStart: start, selectionEnd: end } =
      hasCursor.current && field.current
        ? field.current
        : { selectionStart: draft.length, selectionEnd: draft.length }
    const next = insertIntoExpression(draft, start, end, snippet)
    flushSync(() => {
      setDraft(next.text)
      onChange({ ...target, expression: next.text })
    })
    hasCursor.current = true
    field.current?.setSelectionRange(next.caret, next.caret)
    // to type on; a touch screen would open its keyboard over the chips
    if (window.matchMedia('(pointer: fine)').matches) field.current?.focus()
  }
  const chipProps = {
    size: 'small',
    disabled,
    // the field keeps its focus and cursor
    onMouseDown: (e: React.MouseEvent) => e.preventDefault(),
  } as const
  return (
    <CardThemed sx={{ p: 1, display: 'flex', flexDirection: 'column', gap: 1 }}>
      <Box
        sx={{
          display: 'flex',
          gap: 1,
          alignItems: 'center',
        }}
      >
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
      <TextField
        size="small"
        multiline
        label={t('teamOptimizer.teamTargets.expression')}
        value={draft}
        disabled={disabled}
        inputRef={field}
        onChange={(e) => setDraft(e.target.value)}
        onFocus={() => {
          hasCursor.current = true
        }}
        onBlur={() =>
          draft !== target.expression &&
          onChange({ ...target, expression: draft })
        }
        error={'error' in status}
        slotProps={{ input: { sx: { fontFamily: 'monospace' } } }}
      />
      {'error' in status ? (
        // as high as the value: the chips must not move while one is typing
        <Typography variant="body2" color="error">
          {status.error}
        </Typography>
      ) : (
        <Typography variant="body2">
          {t('teamOptimizer.teamTargets.value')}:{' '}
          <strong>{status.value?.toLocaleString()}</strong>
        </Typography>
      )}
      <Typography
        variant="caption"
        sx={{
          color: 'text.secondary',
        }}
      >
        {t('teamOptimizer.teamTargets.help')}
      </Typography>
      <Box
        sx={{
          display: 'flex',
          flexWrap: 'wrap',
          gap: 0.5,
        }}
      >
        {members.flatMap(({ characterKey, targets }) =>
          targets.map((name) => (
            <Chip
              key={`${characterKey}:${name}`}
              {...chipProps}
              label={
                <>
                  <CharacterName
                    characterKey={characterKey as CharacterKey}
                    gender={gender}
                  />
                  : {name}
                </>
              }
              onClick={() => insert(`[${characterKey}: ${name}]`)}
            />
          ))
        )}
        {team?.teamRotations?.map(({ name }) => (
          <Chip
            key={rotationRef(name)}
            {...chipProps}
            label={`${t('teamOptimizer.teamTargetLabel')}: ${name}`}
            onClick={() => insert(rotationRef(name))}
          />
        ))}
        {functionSnippets.map((snippet) => (
          <Chip
            key={snippet}
            {...chipProps}
            variant="outlined"
            label={snippet}
            onClick={() => insert(`${snippet.split('(')[0]}()`)}
          />
        ))}
      </Box>
    </CardThemed>
  )
}
