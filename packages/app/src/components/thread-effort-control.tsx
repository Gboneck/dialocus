import { useMutation, useQueryClient } from '@tanstack/react-query'
import type { Effort } from '@dialocus/shared'
import { EFFORT_LEVELS } from '@dialocus/shared'
import { threadsApi } from '../api.js'

// Compact, secondary control in the thread header next to the model control:
// shows the thread's effective reasoning effort and lets the user change it
// inline (T-101). Effort is a fixed 5-value enum (unlike the free-text model),
// so the control is a plain select styled as ghost text — picking a value
// immediately writes a per-thread override via PUT /api/threads/:id/effort;
// the next turn runs at the new effort.
export function ThreadEffortControl({ threadId, effectiveEffort }: {
  threadId: string
  effectiveEffort: Effort
}) {
  const queryClient = useQueryClient()

  const updateMutation = useMutation({
    mutationFn: (effort: Effort) => threadsApi.updateEffort(threadId, effort),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['thread', threadId] })
    },
  })

  // While the save is in flight, show the value being saved rather than snapping
  // back to the pre-save prop (the thread query only refreshes on success).
  const shownEffort = updateMutation.isPending && updateMutation.variables
    ? updateMutation.variables
    : effectiveEffort

  return (
    <div className="flex items-center gap-1.5">
      <select
        value={shownEffort}
        onChange={(e) => updateMutation.mutate(e.target.value as Effort)}
        disabled={updateMutation.isPending}
        title="Change effort"
        className="appearance-none bg-transparent text-xs text-gray-400 hover:text-gray-200 px-2 py-1 rounded hover:bg-gray-700/50 transition-colors cursor-pointer focus:outline-none disabled:opacity-50"
      >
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
