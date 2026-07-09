import { useState, useEffect } from 'react'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import type { Project } from '@dialocus/shared'
import { configApi, projectsApi } from '../api.js'
import { ModelCombobox } from './model-combobox.js'

// py-1.5 matches the Run buttons' height rather than the shorter effort select, so
// the field and the chevron that stretches to it stay tappable at phone widths.
const INPUT_CLASS =
  'w-52 bg-transparent border border-gray-600 rounded px-2 py-1.5 text-xs text-gray-300 placeholder-gray-500 focus:outline-none focus:border-blue-500 disabled:opacity-50'

// Compact control on the Tickets tab next to TicketEffortControl: this project's
// ticket-runner model override (T-107). Unlike effort, model ids can't be
// enumerated, so this is free text (a ModelCombobox) rather than a select — an
// empty field means "no override, follow GlobalConfig.ticketModel", whose current
// value labels the placeholder. Committing a value saves { ticketModel: value };
// clearing the field saves null, restoring follow-global. A per-ticket `Model:`
// marker in a ticket file still wins over both — this sets only the project layer.
export function TicketModelControl({ projectId, project }: {
  projectId: string
  project: Project
}) {
  const queryClient = useQueryClient()

  // Only needed to name the global model the empty field falls back to.
  const { data: config } = useQuery({
    queryKey: ['config'],
    queryFn: configApi.get,
  })

  const savedModel = project.ticketModel ?? ''
  const [draft, setDraft] = useState(savedModel)

  // The saved override is the source of truth: adopt it whenever the project query
  // refreshes (including right after our own save resolves).
  useEffect(() => setDraft(savedModel), [savedModel])

  const updateMutation = useMutation({
    mutationFn: (ticketModel: string | null) => projectsApi.update(projectId, { ticketModel }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['project', projectId] })
      queryClient.invalidateQueries({ queryKey: ['projects'] })
    },
  })

  // Blur/Enter/dialog-pick all land here. A commit that doesn't change the stored
  // value is dropped, so tabbing through the field never fires a save.
  const commit = (value: string) => {
    const trimmed = value.trim()
    if (trimmed === savedModel) return
    updateMutation.mutate(trimmed === '' ? null : trimmed)
  }

  return (
    <div
      className="flex items-center gap-1.5"
      title="Ticket-runner model for this project. Applies from the NEXT run — a run in progress keeps the model it started with."
    >
      <ModelCombobox
        value={draft}
        onChange={setDraft}
        onCommit={commit}
        placeholder={config ? `default (${config.ticketModel})` : 'default'}
        disabled={updateMutation.isPending}
        className={INPUT_CLASS}
      />
      {updateMutation.isPending && <span className="text-xs text-gray-500">Saving…</span>}
      {updateMutation.isError && (
        <span className="text-xs text-red-400">{(updateMutation.error as Error).message}</span>
      )}
    </div>
  )
}
