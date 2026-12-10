import ConstructiveTeamOptimizer from './ConstructiveTeamOptimizer'

export default function TeamOptimize({ teamId }: { teamId: string }) {
  return <ConstructiveTeamOptimizer key={teamId} teamId={teamId} />
}
