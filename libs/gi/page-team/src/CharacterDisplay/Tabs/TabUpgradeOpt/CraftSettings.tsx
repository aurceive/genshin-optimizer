import { iconInlineProps } from '@genshin-optimizer/common/svgicons'
import {
  CardThemed,
  ImgIcon,
  InfoTooltip,
  SqBadge,
} from '@genshin-optimizer/common/ui'
import { artifactDefIcon } from '@genshin-optimizer/gi/assets'
import type {
  ArtifactSetKey,
  ArtifactSlotKey,
} from '@genshin-optimizer/gi/consts'
import {
  allArtifactSlotKeys,
  allSubstatKeys,
} from '@genshin-optimizer/gi/consts'
import type { UpOptCraftSettings } from '@genshin-optimizer/gi/db'
import { SlotIcon, StatIcon } from '@genshin-optimizer/gi/svgicons'
import { ArtifactSetName, ArtifactSetTooltip } from '@genshin-optimizer/gi/ui'
import {
  Alert,
  Box,
  Button,
  ButtonGroup,
  CardContent,
  Checkbox,
  FormControlLabel,
  Grid,
  Link,
  Stack,
  Typography,
} from '@mui/material'
import { useMemo } from 'react'
import { Trans, useTranslation } from 'react-i18next'
import type { UpOptCalculatorV2 } from './upOpt'

/**
 * The sets that artifacts are defined of, with the slots they apply to. Sets are
 * dropped when excluded by set exclusion, or when they have no effect on the
 * optimization target. `arbitrary` marks the sets that were only picked because
 * no set mattered for their slot.
 */
function definedSets(calcs: readonly UpOptCalculatorV2[]) {
  const sets = new Map<
    ArtifactSetKey,
    { slotKeys: Set<ArtifactSlotKey>; arbitrary: boolean }
  >()
  const fallbackSlots = new Set<ArtifactSlotKey>()
  for (const { defineSetKeys, defineFallbackSlots } of calcs) {
    defineFallbackSlots.forEach((slotKey) => fallbackSlots.add(slotKey))
    const arbitrarySets = new Set(
      defineFallbackSlots.flatMap((slotKey) => defineSetKeys[slotKey] ?? [])
    )
    for (const slotKey of allArtifactSlotKeys)
      for (const setKey of defineSetKeys[slotKey] ?? []) {
        const arbitrary = arbitrarySets.has(setKey)
        const set = sets.get(setKey) ?? { slotKeys: new Set(), arbitrary }
        set.slotKeys.add(slotKey)
        // it matters to another character
        set.arbitrary &&= arbitrary
        sets.set(setKey, set)
      }
  }
  return {
    defineSets: [...sets]
      .map(([setKey, { slotKeys, arbitrary }]) => ({
        setKey,
        slotKeys: allArtifactSlotKeys.filter((slotKey) =>
          slotKeys.has(slotKey)
        ),
        arbitrary,
      }))
      .sort(
        (a, b) =>
          b.slotKeys.length - a.slotKeys.length ||
          a.setKey.localeCompare(b.setKey)
      ),
    defineFallbackSlots: allArtifactSlotKeys.filter((slotKey) =>
      fallbackSlots.has(slotKey)
    ),
  }
}

/** Whether upgrades also reshape artifacts and define new ones, and how. */
export default function CraftSettings({
  settings: {
    upOptReshape,
    upOptReshapeRolls,
    upOptDefine,
    upOptDefineSubstats,
  },
  onChange,
  reshapeCandidateCount,
  calcs,
  noSets,
  disabled = false,
}: {
  settings: UpOptCraftSettings
  onChange: (change: Partial<UpOptCraftSettings>) => void
  reshapeCandidateCount: number
  /** What was calculated with these settings, for the sets being considered. */
  calcs: readonly UpOptCalculatorV2[]
  /** Shown while there are no such sets. */
  noSets: string
  disabled?: boolean
}) {
  const { t } = useTranslation('page_character_optimize')
  const { t: tk } = useTranslation('statKey_gen')
  const substatLabel = (key: string) =>
    `${tk(key)}${['atk_', 'def_', 'hp_'].includes(key) ? '%' : ''}`
  const { defineSets, defineFallbackSlots } = useMemo(
    () => definedSets(calcs),
    [calcs]
  )
  return (
    <>
      <CardThemed bgt="light">
        <CardContent>
          <Stack spacing={1}>
            <Box
              sx={{
                display: 'flex',
                alignItems: 'center',
              }}
            >
              <FormControlLabel
                control={
                  <Checkbox
                    disabled={disabled}
                    checked={upOptReshape}
                    onChange={(_, upOptReshape) => onChange({ upOptReshape })}
                  />
                }
                label={t('upOptReshape.label')}
              />
              <SqBadge color="info" sx={{ mr: 2 }}>
                {reshapeCandidateCount}
              </SqBadge>
              <InfoTooltip
                title={
                  <Typography>
                    <Trans t={t} i18nKey="upOptReshape.tooltip">
                      Evaluate level 20 artifacts as reshape candidates. Each
                      eligible artifact is scored once per substat pair, for 6
                      total combinations.
                      <br />
                      Note: This requires importing your data using{' '}
                      <Link href="/#/scanner">Irminsul</Link>
                    </Trans>
                  </Typography>
                }
              />
            </Box>
            <Box>
              <Typography
                variant="body2"
                sx={{
                  color: 'text.secondary',
                }}
              >
                {t('upOptReshape.rolls')}
              </Typography>
              <ButtonGroup size="small" sx={{ mt: 0.5 }}>
                {[2, 3, 4].map((rolls) => (
                  <Button
                    key={rolls}
                    color={
                      upOptReshapeRolls === rolls ? 'success' : 'secondary'
                    }
                    variant="contained"
                    disabled={disabled}
                    onClick={() =>
                      onChange({
                        upOptReshapeRolls: rolls,
                      })
                    }
                  >
                    {t('upOptReshape.rollOption', { count: rolls })}
                  </Button>
                ))}
              </ButtonGroup>
            </Box>
          </Stack>
        </CardContent>
      </CardThemed>
      <CardThemed bgt="light">
        <CardContent>
          <Stack spacing={1}>
            <Box
              sx={{
                display: 'flex',
                alignItems: 'center',
              }}
            >
              <FormControlLabel
                control={
                  <Checkbox
                    disabled={disabled}
                    checked={upOptDefine}
                    onChange={(_, upOptDefine) =>
                      onChange({
                        upOptDefine,
                      })
                    }
                  />
                }
                label={t('upOptDefine.label')}
              />
              <InfoTooltip
                title={<Typography>{t('upOptDefine.tooltip')}</Typography>}
              />
            </Box>
            <Box>
              <Typography
                variant="body2"
                sx={{
                  color: 'text.secondary',
                }}
              >
                {t('upOptDefine.substats')}
                <SqBadge color="info" sx={{ ml: 1 }}>
                  {upOptDefineSubstats.length}
                </SqBadge>
              </Typography>
              <Grid container spacing={0.5} sx={{ mt: 0.5 }}>
                {allSubstatKeys.map((key) => {
                  const selected = upOptDefineSubstats.includes(key)
                  return (
                    <Grid key={key}>
                      <Button
                        size="small"
                        color={selected ? 'success' : 'secondary'}
                        variant="contained"
                        disabled={disabled}
                        startIcon={<StatIcon statKey={key} />}
                        onClick={() => {
                          const next = selected
                            ? upOptDefineSubstats.filter((k) => k !== key)
                            : [...upOptDefineSubstats, key]
                          onChange({
                            upOptDefineSubstats: next,
                          })
                        }}
                      >
                        {substatLabel(key)}
                      </Button>
                    </Grid>
                  )
                })}
              </Grid>
            </Box>
            <Box>
              <Typography
                variant="body2"
                sx={{
                  color: 'text.secondary',
                }}
              >
                {t('upOptDefine.sets')}
                <SqBadge color="info" sx={{ ml: 1 }}>
                  {defineSets.length}
                </SqBadge>
              </Typography>
              {defineSets.length ? (
                <Box
                  sx={{
                    display: 'flex',
                    flexWrap: 'wrap',
                    gap: 0.5,
                    mt: 0.5,
                  }}
                >
                  {defineSets.map(({ setKey, slotKeys, arbitrary }) => (
                    <ArtifactSetTooltip key={setKey} setKey={setKey}>
                      <SqBadge color={arbitrary ? 'warning' : 'primary'}>
                        <Typography>
                          <ImgIcon size={1.5} src={artifactDefIcon(setKey)} />{' '}
                          <ArtifactSetName setKey={setKey} />
                          {slotKeys.length < allArtifactSlotKeys.length && (
                            <>
                              {' '}
                              {slotKeys.map((slotKey) => (
                                <SlotIcon
                                  key={slotKey}
                                  slotKey={slotKey}
                                  iconProps={iconInlineProps}
                                />
                              ))}
                            </>
                          )}
                        </Typography>
                      </SqBadge>
                    </ArtifactSetTooltip>
                  ))}
                </Box>
              ) : (
                <Typography
                  variant="caption"
                  sx={{
                    color: 'text.secondary',
                  }}
                >
                  {noSets}
                </Typography>
              )}
              {!!defineFallbackSlots.length && (
                <Alert severity="warning" sx={{ mt: 1 }}>
                  {t('upOptDefine.setsArbitrary')}{' '}
                  {defineFallbackSlots.map((slotKey) => (
                    <SlotIcon
                      key={slotKey}
                      slotKey={slotKey}
                      iconProps={iconInlineProps}
                    />
                  ))}
                </Alert>
              )}
            </Box>
          </Stack>
        </CardContent>
      </CardThemed>
    </>
  )
}
