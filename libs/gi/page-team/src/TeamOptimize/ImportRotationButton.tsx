import { useBoolState } from '@genshin-optimizer/common/react-util'
import { CardThemed, ModalWrapper } from '@genshin-optimizer/common/ui'
import type { CharacterKey } from '@genshin-optimizer/gi/consts'
import { allCharacterKeys } from '@genshin-optimizer/gi/consts'
import { rotationName } from '@genshin-optimizer/gi/db'
import { useDatabase, useDBMeta, useTeam } from '@genshin-optimizer/gi/db-ui'
import {
  CharacterName,
  importStellarRotation,
  type RotationImportReport,
  WeaponName,
} from '@genshin-optimizer/gi/ui'
import CloseIcon from '@mui/icons-material/Close'
import FileOpenIcon from '@mui/icons-material/FileOpen'
import UploadIcon from '@mui/icons-material/Upload'
import {
  Alert,
  Box,
  Button,
  CardContent,
  CardHeader,
  Divider,
  IconButton,
  TextField,
  Typography,
} from '@mui/material'
import { type ReactNode, useDeferredValue, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { addRotation } from './rotations'

/** Makes a team target of the attacks that Stellar Optimizer exports. */
export default function ImportRotationButton({
  teamId,
  disabled,
}: {
  teamId: string
  disabled: boolean
}) {
  const { t } = useTranslation('page_team')
  const [show, onShow, onClose] = useBoolState(false)
  return (
    <>
      <Button
        size="small"
        color="info"
        startIcon={<UploadIcon />}
        disabled={disabled}
        onClick={onShow}
      >
        {t('teamOptimizer.rotation.import')}
      </Button>
      <ModalWrapper open={show} onClose={onClose}>
        <ImportCard teamId={teamId} onClose={onClose} />
      </ModalWrapper>
    </>
  )
}

function ImportCard({
  teamId,
  onClose,
}: {
  teamId: string
  onClose: () => void
}) {
  const { t } = useTranslation('page_team')
  const database = useDatabase()
  const team = useTeam(teamId)
  const [text, setText] = useState('')
  const [name, setName] = useState(() =>
    t('teamOptimizer.rotation.defaultName')
  )
  const json = useDeferredValue(text)
  const result = useMemo(
    () =>
      json.trim()
        ? (importStellarRotation(database, teamId, json, '') ?? 'invalid')
        : undefined,
    [database, json, team, teamId]
  )
  const finalName = rotationName(name)
  const found =
    result && result !== 'invalid' && result.rotation.moments.length
      ? result
      : undefined
  return (
    <CardThemed>
      <CardHeader
        title={t('teamOptimizer.rotation.title')}
        action={
          <IconButton onClick={onClose}>
            <CloseIcon />
          </IconButton>
        }
      />
      <Divider />
      <CardContent sx={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
        <Typography>{t('teamOptimizer.rotation.description')}</Typography>
        <TextField
          fullWidth
          multiline
          rows={4}
          label={t('teamOptimizer.rotation.label')}
          value={text}
          onChange={(e) => setText(e.target.value)}
          error={result === 'invalid'}
          helperText={
            result === 'invalid' && t('teamOptimizer.rotation.invalid')
          }
          slotProps={{ htmlInput: { spellCheck: false } }}
        />
        <Button
          component="label"
          color="info"
          startIcon={<FileOpenIcon />}
          sx={{ alignSelf: 'flex-start' }}
        >
          {t('teamOptimizer.rotation.file')}
          <input
            hidden
            type="file"
            accept=".json,.txt,application/json,text/plain"
            onChange={async (e) => {
              const input = e.target
              const file = input.files?.[0]
              if (file) setText(await file.text())
              input.value = '' // the same file can be opened again
            }}
          />
        </Button>
        {result && result !== 'invalid' && !found && (
          <Alert severity="error">
            {t('teamOptimizer.rotation.noAttacks')}
          </Alert>
        )}
        {result && result !== 'invalid' && (
          <ImportReport
            report={result.report}
            time={result.rotation.time}
            contexts={result.rotation.moments.length}
          />
        )}
        {found && (
          <>
            <TextField
              size="small"
              label={t('teamOptimizer.rotation.name')}
              value={name}
              onChange={(e) => setName(e.target.value)}
              error={!finalName}
              helperText={
                team?.teamRotations?.some((other) => other.name === finalName)
                  ? t('teamOptimizer.rotation.replaces')
                  : undefined
              }
            />
            <Typography variant="body2" color="text.secondary">
              {t('teamOptimizer.rotation.fixed')}
            </Typography>
          </>
        )}
        <Box sx={{ display: 'flex', justifyContent: 'flex-end', gap: 1 }}>
          <Button color="secondary" onClick={onClose}>
            {t('teamOptimizer.rotation.cancel')}
          </Button>
          <Button
            color="success"
            disabled={!found || !finalName || json !== text}
            onClick={() => {
              if (!found) return
              addRotation(database, teamId, {
                ...found.rotation,
                name: finalName,
              })
              onClose()
            }}
          >
            {t('teamOptimizer.rotation.confirm')}
          </Button>
        </Box>
      </CardContent>
    </CardThemed>
  )
}

const formatHits = (hits: number) =>
  hits.toLocaleString(undefined, { maximumFractionDigits: 2 })

function ImportReport({
  report,
  time,
  contexts,
}: {
  report: RotationImportReport
  time?: number
  contexts: number
}) {
  const { t } = useTranslation('page_team')
  const {
    hits,
    missingCharacters,
    unknownAttacks,
    unknownBuffs,
    otherWeapons,
    simplified,
  } = report
  return (
    <>
      <Box>
        {Object.entries(hits).map(([character, count]) => (
          <Typography key={character}>
            <Name character={character} /> —{' '}
            {t('teamOptimizer.rotation.hits', { hits: formatHits(count) })}
          </Typography>
        ))}
        <Typography variant="body2" color="text.secondary">
          {time !== undefined &&
            `${t('teamOptimizer.rotation.seconds', { time })}, `}
          {t('teamOptimizer.rotation.contexts', { count: contexts })}
        </Typography>
      </Box>
      <Notice
        title={t('teamOptimizer.rotation.missingCharacters')}
        items={missingCharacters.map((key) => (
          <Name key={key} character={key} />
        ))}
      />
      <Notice
        title={t('teamOptimizer.rotation.unknownAttacks')}
        items={unknownAttacks.map(({ character, path, hits }) => (
          <span key={`${character} ${path}`}>
            <Name character={character} />: {path} ({formatHits(hits)})
          </span>
        ))}
      />
      <Notice
        title={t('teamOptimizer.rotation.unknownBuffs')}
        items={unknownBuffs.map(({ owner, path, value }) => (
          <span key={`${owner} ${path} ${value}`}>
            {owner !== 'team' && (
              <>
                <Name character={owner} />:{' '}
              </>
            )}
            {path}
            {value !== undefined && ` = ${value}`}
          </span>
        ))}
      />
      <Notice
        title={t('teamOptimizer.rotation.otherWeapons')}
        items={otherWeapons.map(({ character, weapon }) => (
          <span key={`${character} ${weapon}`}>
            <Name character={character} />: <WeaponName weaponKey={weapon} />
          </span>
        ))}
      />
      <Notice
        title={t('teamOptimizer.rotation.simplified')}
        items={simplified.map(({ field, hits }) => (
          <span key={field}>
            {field} ({formatHits(hits)})
          </span>
        ))}
      />
    </>
  )
}

function Notice({ title, items }: { title: string; items: ReactNode[] }) {
  if (!items.length) return null
  return (
    <Alert severity="warning">
      {title}
      <Box component="ul" sx={{ m: 0, pl: 2 }}>
        {items.map((item, i) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: the list is not edited
          <li key={i}>{item}</li>
        ))}
      </Box>
    </Alert>
  )
}

/** The name of a character, which the import may not know. */
function Name({ character }: { character: string }) {
  const { gender } = useDBMeta()
  return allCharacterKeys.includes(character as CharacterKey) ? (
    <CharacterName characterKey={character as CharacterKey} gender={gender} />
  ) : (
    character
  )
}
