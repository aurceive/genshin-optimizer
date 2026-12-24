import { CardThemed } from '@genshin-optimizer/common/ui'
import { weaponAsset } from '@genshin-optimizer/gi/assets'
import {
  getLevelString as getWeaponLevelString,
  type LocationCharacterKey,
} from '@genshin-optimizer/gi/consts'
import type { ICachedWeapon } from '@genshin-optimizer/gi/db'
import { useDatabase } from '@genshin-optimizer/gi/db-ui'
import { getWeaponSheet } from '@genshin-optimizer/gi/sheets'
import { getWeaponStat, weaponHasRefinement } from '@genshin-optimizer/gi/stats'
import { computeUIData } from '@genshin-optimizer/gi/uidata'
import { dataObjForWeapon, input } from '@genshin-optimizer/gi/wr'
import { Box, Chip } from '@mui/material'
import { useMemo } from 'react'
import { CharIconSide } from '../character'
import { WeaponStat } from './WeaponCardNano'
import { WeaponNameTooltip } from './WeaponNameTooltip'

/** A weapon as a narrow card, to sit next to `ArtifactCardTile`. */
export function WeaponCardTile({
  weapon,
  ownLocation,
}: {
  weapon: ICachedWeapon
  ownLocation: LocationCharacterKey
}) {
  const database = useDatabase()
  const data = useMemo(
    () =>
      computeUIData([
        getWeaponSheet(weapon.key).data,
        dataObjForWeapon(weapon),
      ]),
    [weapon]
  )
  return (
    <CardThemed sx={{ height: '100%', border: 2, borderColor: 'transparent' }}>
      <Box
        className={`grad-${getWeaponStat(weapon.key).rarity}star`}
        sx={{ position: 'relative' }}
      >
        <WeaponNameTooltip weaponKey={weapon.key}>
          <Box
            component="img"
            src={weaponAsset(weapon.key, weapon.ascension >= 2)}
            sx={{ width: '100%', display: 'block' }}
          />
        </WeaponNameTooltip>
        <Chip
          size="small"
          color="primary"
          label={
            <strong>
              {getWeaponLevelString(weapon.level, weapon.ascension)}
            </strong>
          }
          sx={{ position: 'absolute', top: 2, left: 2 }}
        />
        {weapon.location && weapon.location !== ownLocation && (
          <Chip
            size="small"
            color="secondary"
            label={
              <CharIconSide
                characterKey={database.chars.LocationToCharacterKey(
                  weapon.location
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
        {weaponHasRefinement(weapon.key) && (
          <Chip
            size="small"
            color="info"
            label={<strong>R{weapon.refinement}</strong>}
            sx={{ position: 'absolute', bottom: 2, right: 2 }}
          />
        )}
      </Box>
      <Box sx={{ p: 0.5 }}>
        <WeaponStat node={data.get(input.weapon.main)} />
        <WeaponStat node={data.get(input.weapon.sub)} />
      </Box>
    </CardThemed>
  )
}
