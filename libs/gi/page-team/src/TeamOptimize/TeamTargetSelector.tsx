import { useDataManagerValues } from '@genshin-optimizer/common/database-ui'
import { useBoolState } from '@genshin-optimizer/common/react-util'
import { CardThemed, ModalWrapper, SqBadge } from '@genshin-optimizer/common/ui'
import type { CharacterKey } from '@genshin-optimizer/gi/consts'
import type { TeamTargetRef } from '@genshin-optimizer/gi/db'
import { useDatabase, useDBMeta, useTeam } from '@genshin-optimizer/gi/db-ui'
import { CharacterName, CharIconSide } from '@genshin-optimizer/gi/ui'
import CloseIcon from '@mui/icons-material/Close'
import GroupsIcon from '@mui/icons-material/Groups'
import { Masonry } from '@mui/lab'
import type { ButtonProps } from '@mui/material'
import {
  Alert,
  Box,
  Button,
  CardContent,
  CardHeader,
  Divider,
  IconButton,
  MenuItem,
  MenuList,
  Stack,
  useMediaQuery,
  useTheme,
} from '@mui/material'
import { type ReactNode, useMemo } from 'react'
import { useTranslation } from 'react-i18next'
import { targetGroups, targetKey } from './targets'

/** The targets of the team and its members, also after they are edited. */
function useTargetGroups(teamId: string) {
  const database = useDatabase()
  const team = useTeam(teamId)
  // The team object does not change when a member's targets are edited.
  const teamChars = useDataManagerValues(database.teamChars)
  return useMemo(
    () => targetGroups(database, teamId),
    [database, teamId, team, teamChars]
  )
}

/**
 * The target selector of the single optimizer for a team: a button with the
 * chosen target, and a window with all targets of the team and its members.
 */
export default function TeamTargetSelector({
  teamId,
  target,
  setTarget,
  defaultText,
  disabled = false,
  buttonProps = {},
}: {
  teamId: string
  target?: TeamTargetRef
  setTarget: (target: TeamTargetRef) => void
  defaultText?: string
  disabled?: boolean
  buttonProps?: ButtonProps
}) {
  const { t } = useTranslation(['page_character_optimize', 'page_team'])
  const [show, onShow, onClose] = useBoolState(false)
  const groups = useTargetGroups(teamId)
  const key = target && targetKey(target)
  // The target may have been renamed or deleted since it was chosen.
  const missing =
    !!key &&
    !groups.some(({ targets }) => targets.some((ref) => targetKey(ref) === key))
  return (
    <>
      <Button
        color={missing ? 'error' : 'info'}
        onClick={onShow}
        disabled={disabled}
        sx={{ flexGrow: 1 }}
        size="small"
        {...buttonProps}
      >
        {target && !missing ? (
          <TargetDisplay target={target} />
        ) : (
          <strong>
            {missing
              ? t('page_team:teamOptimizer.missingTarget')
              : (defaultText ?? t('targetSelector.selectOptTarget'))}
          </strong>
        )}
      </Button>
      <ModalWrapper open={show} onClose={onClose}>
        <CardThemed>
          <CardHeader
            title={t('targetSelectorTitle')}
            action={
              <IconButton onClick={onClose}>
                <CloseIcon />
              </IconButton>
            }
          />
          <Divider />
          <CardContent>
            {groups.length ? (
              <Masonry columns={{ xs: 1, sm: 2, md: 3 }} spacing={1}>
                {groups.map(({ character, targets }) => (
                  <CardThemed bgt="light" key={character ?? ''}>
                    <CardHeader
                      avatar={<OwnerIcon character={character} />}
                      title={<OwnerName character={character} />}
                      titleTypographyProps={{ variant: 'subtitle1' }}
                    />
                    <Divider />
                    <MenuList>
                      {targets.map((ref) => (
                        <MenuItem
                          key={targetKey(ref)}
                          selected={targetKey(ref) === key}
                          style={{ whiteSpace: 'normal' }}
                          onClick={() => {
                            onClose()
                            setTarget(ref)
                          }}
                        >
                          {nameOf(ref)}
                        </MenuItem>
                      ))}
                    </MenuList>
                  </CardThemed>
                ))}
              </Masonry>
            ) : (
              <Alert severity="info">
                {t('page_team:teamOptimizer.noTargets')}
              </Alert>
            )}
          </CardContent>
        </CardThemed>
      </ModalWrapper>
    </>
  )
}

const nameOf = (target: TeamTargetRef) =>
  'teamTarget' in target ? target.teamTarget : target.target

function OwnerIcon({ character }: { character?: CharacterKey }) {
  return character ? (
    <CharIconSide characterKey={character} sideMargin />
  ) : (
    <GroupsIcon />
  )
}

function OwnerName({ character }: { character?: CharacterKey }): ReactNode {
  const { t } = useTranslation('page_team')
  const { gender } = useDBMeta()
  return character ? (
    <CharacterName characterKey={character} gender={gender} />
  ) : (
    t('teamOptimizer.teamTargets.title')
  )
}

function TargetDisplay({ target }: { target: TeamTargetRef }) {
  const theme = useTheme()
  const isMobile = useMediaQuery(theme.breakpoints.down('md'))
  const character = 'teamTarget' in target ? undefined : target.character
  return (
    <Stack
      direction="row"
      divider={<Divider orientation="vertical" flexItem />}
      spacing={0.5}
    >
      <Box sx={{ display: 'flex', gap: 1, alignItems: 'center' }}>
        <OwnerIcon character={character} />
        {!isMobile && (
          <span>
            <OwnerName character={character} />
          </span>
        )}
      </Box>
      <Box sx={{ display: 'flex', alignItems: 'center' }}>
        <SqBadge sx={{ whiteSpace: 'normal' }}>
          <strong>{nameOf(target)}</strong>
        </SqBadge>
      </Box>
    </Stack>
  )
}
