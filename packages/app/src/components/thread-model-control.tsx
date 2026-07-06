import { useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { threadsApi } from '../api.js'
import { ModelCombobox } from './model-combobox.js'

// Compact, secondary control in the thread header: shows the thread's effective
// chat model and lets the user change it inline (T-090). Editing writes a per-thread
// override via PUT /api/threads/:id/model; the next turn runs under the new model.
export function ThreadModelControl({ threadId, effectiveModel }: {
  threadId: string
  effectiveModel: string
}) {
  const queryClient = useQueryClient()
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState(effectiveModel)

  const updateMutation = useMutation({
    mutationFn: () => threadsApi.updateModel(threadId, draft.trim()),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['thread', threadId] })
      setEditing(false)
    },
  })

  if (!editing) {
    return (
      <button
        onClick={() => { setDraft(effectiveModel); setEditing(true) }}
        title="Change model"
        className="text-xs text-gray-400 hover:text-gray-200 px-2 py-1 rounded hover:bg-gray-700/50 transition-colors"
      >
        {effectiveModel}
      </button>
    )
  }

  return (
    <div className="flex items-center gap-1.5">
      <div className="w-48">
        <ModelCombobox
          value={draft}
          onChange={setDraft}
          disabled={updateMutation.isPending}
          className="w-full bg-gray-800 border border-gray-600 rounded px-2 py-1 text-xs text-white placeholder-gray-500 focus:outline-none focus:border-blue-500 disabled:opacity-50"
        />
      </div>
      <button
        onClick={() => updateMutation.mutate()}
        disabled={updateMutation.isPending || draft.trim().length === 0}
        className="text-xs border border-gray-600 text-gray-300 rounded px-2 py-1 hover:bg-gray-700/50 disabled:opacity-50"
      >
        {updateMutation.isPending ? 'Saving…' : 'Save'}
      </button>
      <button
        onClick={() => { setEditing(false); updateMutation.reset() }}
        disabled={updateMutation.isPending}
        className="text-xs text-gray-500 hover:text-gray-300 px-1 disabled:opacity-50"
      >
        Cancel
      </button>
      {updateMutation.isError && (
        <span className="text-xs text-red-400">{(updateMutation.error as Error).message}</span>
      )}
    </div>
  )
}
