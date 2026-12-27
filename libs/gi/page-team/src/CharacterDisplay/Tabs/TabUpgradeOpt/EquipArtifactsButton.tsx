import { useBoolState } from '@genshin-optimizer/common/react-util'
import { objMap } from '@genshin-optimizer/common/util'
import {
  allArtifactSlotKeys,
  charKeyToLocCharKey,
} from '@genshin-optimizer/gi/consts'
import { TeamCharacterContext, useDatabase } from '@genshin-optimizer/gi/db-ui'
import { EquipBuildModal } from '@genshin-optimizer/gi/ui'
import type { BuildIds } from '@genshin-optimizer/gi/upopt'
import CheckroomIcon from '@mui/icons-material/Checkroom'
import { Box, Button, Tooltip, Typography } from '@mui/material'
import { useContext } from 'react'

/** Puts artifacts into the current build; the other slots keep theirs. */
export function EquipArtifactsButton({
  artifactIds,
}: {
  artifactIds: BuildIds
}) {
  const database = useDatabase()
  const {
    loadoutDatum,
    loadoutDatum: { buildType, buildId },
    teamChar: { key: characterKey },
  } = useContext(TeamCharacterContext)
  const [show, onShow, onHide] = useBoolState()
  const weapon = database.teams.getLoadoutWeapon(loadoutDatum)
  const current = objMap(
    database.teams.getLoadoutArtifacts(loadoutDatum),
    (art) => art?.id
  )
  const changed = allArtifactSlotKeys.flatMap((slotKey) => {
    const id = artifactIds[slotKey]
    return id && id !== current[slotKey] && database.arts.get(id)
      ? [{ slotKey, id }]
      : []
  })

  return (
    <>
      <EquipBuildModal
        currentName={
          buildType === 'real' ? database.builds.get(buildId)!.name : 'Equipped'
        }
        currentWeaponId={weapon?.id}
        currentArtifactIds={current}
        newWeaponId={weapon?.id}
        newArtifactIds={objMap(
          current,
          (id, slotKey) =>
            changed.find((change) => change.slotKey === slotKey)?.id ?? id
        )}
        show={show}
        onEquip={() => {
          if (buildType === 'equipped')
            for (const { id } of changed)
              database.arts.set(id, {
                location: charKeyToLocCharKey(characterKey),
              })
          else if (buildType === 'real')
            database.builds.set(buildId, (build) => {
              for (const { slotKey, id } of changed)
                build.artifactIds[slotKey] = id
            })
        }}
        onHide={onHide}
      />
      <Tooltip title={<Typography>Equip</Typography>} placement="top" arrow>
        <Box>
          <Button
            color="info"
            size="small"
            onClick={onShow}
            disabled={!changed.length}
          >
            <CheckroomIcon />
          </Button>
        </Box>
      </Tooltip>
    </>
  )
}
