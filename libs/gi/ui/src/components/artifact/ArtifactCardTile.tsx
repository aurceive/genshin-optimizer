import { CardThemed } from '@genshin-optimizer/common/ui'
import { artifactAsset, imgAssets } from '@genshin-optimizer/gi/assets'
import {
  type ArtifactSlotKey,
  allElementWithPhyKeys,
  type LocationCharacterKey,
} from '@genshin-optimizer/gi/consts'
import { useArtifact, useDatabase } from '@genshin-optimizer/gi/db-ui'
import { StatIcon } from '@genshin-optimizer/gi/svgicons'
import { getMainStatDisplayStr } from '@genshin-optimizer/gi/util'
import { alpha, Box, Chip, useTheme } from '@mui/material'
import { CharIconSide } from '../character'
import { SubstatDisplay } from './ArtifactCardNano'
import { ArtifactTooltip } from './ArtifactTooltip'
import { artifactLevelVariant } from './util'

/**
 * An artifact as a narrow card, the picture over the substats, so that it stays
 * readable in a column. Shows who else wears it.
 */
export function ArtifactCardTile({
  artifactId,
  slotKey,
  ownLocation,
  highlight = false,
  mainStatAssumptionLevel = 0,
}: {
  artifactId: string | undefined
  slotKey: ArtifactSlotKey
  ownLocation: LocationCharacterKey
  highlight?: boolean
  mainStatAssumptionLevel?: number
}) {
  const art = useArtifact(artifactId)
  const database = useDatabase()
  const theme = useTheme()
  const element = allElementWithPhyKeys.find((ele) =>
    art?.mainStatKey.includes(ele)
  )
  const mainStatLevel = art
    ? Math.max(Math.min(mainStatAssumptionLevel, art.rarity * 4), art.level)
    : 0
  const isAssumed = !!art && mainStatLevel > art.level
  return (
    <CardThemed
      sx={{
        height: '100%',
        border: 2,
        borderColor: highlight ? 'info.main' : 'transparent',
      }}
    >
      {!art ? (
        <Box
          component="img"
          src={imgAssets.slot[slotKey]}
          sx={{ width: '50%', display: 'block', m: '25%', opacity: 0.7 }}
        />
      ) : (
        <>
          <Box
            className={`grad-${art.rarity}star`}
            sx={{ position: 'relative' }}
          >
            <ArtifactTooltip art={art}>
              <Box
                component="img"
                src={artifactAsset(art.setKey, art.slotKey)}
                sx={{ width: '100%', display: 'block' }}
              />
            </ArtifactTooltip>
            <Chip
              size="small"
              label={<strong>+{art.level}</strong>}
              color={artifactLevelVariant(art.level)}
              sx={{ position: 'absolute', top: 2, left: 2 }}
            />
            {art.location && art.location !== ownLocation && (
              <Chip
                size="small"
                color="secondary"
                label={
                  <CharIconSide
                    characterKey={database.chars.LocationToCharacterKey(
                      art.location
                    )}
                  />
                }
                sx={{
                  position: 'absolute',
                  top: 2,
                  right: 2,
                  overflow: 'visible',
                  '.MuiChip-label': { overflow: 'visible' },
                }}
              />
            )}
            <Chip
              size="small"
              icon={<StatIcon statKey={art.mainStatKey} />}
              label={
                <Box
                  component="span"
                  sx={{
                    color: isAssumed ? 'warning.main' : undefined,
                  }}
                >
                  {getMainStatDisplayStr(
                    art.mainStatKey,
                    art.rarity,
                    mainStatLevel
                  )}
                </Box>
              }
              sx={{
                position: 'absolute',
                bottom: 2,
                left: '50%',
                transform: 'translateX(-50%)',
                backgroundColor: alpha(
                  element
                    ? theme.palette[element].main
                    : theme.palette.secondary.main,
                  0.8
                ),
              }}
            />
          </Box>
          <Box sx={{ p: 0.5 }}>
            {art.substats.map((stat, i) => (
              <SubstatDisplay key={i + stat.key} stat={stat} />
            ))}
            {art.unactivatedSubstats?.map((stat, i) => (
              <SubstatDisplay
                key={i + stat.key}
                stat={stat}
                isActiveStat={false}
              />
            ))}
          </Box>
        </>
      )}
    </CardThemed>
  )
}
