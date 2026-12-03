export type SearchAssignment = Record<string, string[]>

export type SearchEvaluation = {
  objective: number
  constraints: number[]
  feasible: boolean
}
