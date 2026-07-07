import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import type { Effort, Project } from '@dialocus/shared'
import { EFFORT_LEVELS } from '@dialocus/shared'
import { configApi, projectsApi } from '../api.js'

// Sentinel select value for "no override — follow GlobalConfig.ticketEffort".
// Safe because EFFORT_LEVELS can never contain it (fixed zod enum).
const FOLLOW_GLOBAL = 'default'

// Compact control on the Tickets tab next to Run Next / Run All: this project's
// ticket-runner effort override (T-102), modeled on ThreadEffortControl. Picking
// a level saves { ticketEffort: level } immediately; picking "default" saves
// null, clearing the override back to the global setting (whose current value
// labels the default option). A per-ticket `Effort:` marker in a ticket file
// still wins over both — this control only sets the project layer.
export function TicketEffortControl({ projectId, project }: {
  projectId: string
  project: Project
}) {
  const queryClient = useQueryClient()

  // Only needed to label the default option with the effective global value.
  const { data: config } = useQuery({
    queryKey: ['config'],
    queryFn: configApi.get,
  })

  const updateMutation = useMutation({
    mutationFn: (ticketEffort: Effort | null) => projectsApi.update(projectId, { ticketEffort }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['project', projectId] })
      queryClient.invalidateQueries({ queryKey: ['projects'] })
    },
  })

  // While the save is in flight, show the value being saved rather than snapping
  // back to the pre-save prop (the project query only refreshes on success).
  // `variables` is null when clearing to default, so check isPending alone.
  const shownValue = updateMutation.isPending
    ? updateMutation.variables ?? FOLLOW_GLOBAL
    : project.ticketEffort ?? FOLLOW_GLOBAL

  return (
    <div className="flex items-center gap-1.5">
      <select
        value={shownValue}
        onChange={(e) => updateMutation.mutate(e.target.value === FOLLOW_GLOBAL ? null : e.target.value as Effort)}
        disabled={updateMutation.isPending}
        title="Ticket-runner effort for this project. Applies from the NEXT run — a run in progress keeps the effort it started with."
        className="appearance-none bg-transparent text-xs text-gray-400 hover:text-gray-200 px-2 py-1 rounded hover:bg-gray-700/50 transition-colors cursor-pointer focus:outline-none disabled:opacity-50"
      >
        <option value={FOLLOW_GLOBAL} className="bg-gray-800 text-white">
          effort: default{config ? ` (${config.ticketEffort})` : ''}
        </option>
        {EFFORT_LEVELS.map((level) => (
          <option key={level} value={level} className="bg-gray-800 text-white">
            effort: {level}
          </option>
        ))}
      </select>
      {updateMutation.isPending && <span className="text-xs text-gray-500">Saving…</span>}
      {updateMutation.isError && (
        <span className="text-xs text-red-400">{(updateMutation.error as Error).message}</span>
      )}
    </div>
  )
}
