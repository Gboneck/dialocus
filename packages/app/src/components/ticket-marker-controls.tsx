import { useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import type { Effort } from '@dialocus/shared'
import { EFFORT_LEVELS } from '@dialocus/shared'
import { projectsApi, type TicketMarkers, type TicketRow } from '../api.js'
import { ModelPickerDialog } from './model-combobox.js'

// Sentinel select value for "no marker — follow the project, then global, setting".
// Safe because EFFORT_LEVELS can never contain it (fixed zod enum).
const NO_MARKER = 'default'

// Triage controls on a pending queue row or a backlog row (T-109): pin this one
// ticket's runner model and effort without opening it. Both write the ticket file's
// marker lines, which stay the single source of truth — the runner, the resolution
// chain (marker → project → global) and the env handoff are untouched.
//
// Deliberately not disabled during a run: a marker edit is a ticket *content* edit,
// like an editor-modal save. Only the list-file rewrites (move, delete) race the
// runner and take its 409. Completed ✅/❌ rows render static badges instead, since
// history isn't editable.
export function TicketMarkerControls({ projectId, ticket }: {
  projectId: string
  ticket: TicketRow
}) {
  const [pickerOpen, setPickerOpen] = useState(false)
  const queryClient = useQueryClient()

  // One mutation for both controls, so a model save and an effort save can never
  // overlap on the same file — each rewrites the whole ticket, and the loser of a
  // race would write back content that predates the winner.
  const saveMarkers = useMutation({
    mutationFn: (markers: TicketMarkers) => projectsApi.ticketMarkers(projectId, ticket.filename, markers),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['ticketQueue', projectId] })
      // The editor modal reads this key. Without it, opening the ticket right after
      // a marker save would load pre-save content and re-save it over the marker.
      queryClient.invalidateQueries({ queryKey: ['ticketContent', projectId, ticket.filename] })
    },
  })

  // Which control is mid-save: the key present in the variables is the one being
  // written (an absent key leaves that marker alone, server-side).
  const savingModel = saveMarkers.isPending && saveMarkers.variables.model !== undefined
  const savingEffort = saveMarkers.isPending && saveMarkers.variables.effort !== undefined

  // While a save is in flight show the value being written, rather than snapping
  // back to the row's pre-save value (the queue query only refreshes on success).
  const shownEffort = savingEffort
    ? saveMarkers.variables.effort ?? NO_MARKER
    : ticket.effort ?? NO_MARKER

  const stopRowClick = (e: React.MouseEvent) => e.stopPropagation()

  return (
    <div className="mt-0.5 flex flex-wrap items-center gap-1" onClick={stopRowClick}>
      <button
        type="button"
        onClick={() => setPickerOpen(true)}
        disabled={saveMarkers.isPending}
        title="Per-ticket model override — wins over the project and global setting for this ticket's runs"
        className={`px-2 py-1 text-xs rounded hover:bg-gray-700/50 disabled:opacity-50 transition-colors ${
          ticket.model ? 'text-gray-300' : 'text-gray-500'
        }`}
      >
        {savingModel ? 'Saving…' : ticket.model ?? 'model: default'}
      </button>

      {/* Five enum values don't need a dialog, and a native select is the
          mobile-friendly move (the thread-effort-control pattern). */}
      <select
        value={shownEffort}
        onChange={(e) => saveMarkers.mutate({
          effort: e.target.value === NO_MARKER ? null : e.target.value as Effort,
        })}
        disabled={saveMarkers.isPending}
        title="Per-ticket effort override — wins over the project and global setting for this ticket's runs"
        className={`appearance-none bg-transparent px-2 py-1 text-xs rounded hover:bg-gray-700/50 transition-colors cursor-pointer focus:outline-none disabled:opacity-50 ${
          ticket.effort ? 'text-gray-300' : 'text-gray-500'
        }`}
      >
        <option value={NO_MARKER} className="bg-gray-800 text-white">effort: default</option>
        {EFFORT_LEVELS.map((level) => (
          <option key={level} value={level} className="bg-gray-800 text-white">
            effort: {level}
          </option>
        ))}
      </select>

      {savingEffort && <span className="text-xs text-gray-500">Saving…</span>}
      {saveMarkers.isError && (
        <span className="text-xs text-red-400">{(saveMarkers.error as Error).message}</span>
      )}

      <ModelPickerDialog
        open={pickerOpen}
        onOpenChange={setPickerOpen}
        value={ticket.model ?? ''}
        onPick={(model) => saveMarkers.mutate({ model })}
        // Offered only when there's a marker to clear.
        onUseProjectDefault={ticket.model ? () => saveMarkers.mutate({ model: null }) : undefined}
        showCustomIdInput
      />
    </div>
  )
}
