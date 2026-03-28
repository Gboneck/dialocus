import { useState } from 'react'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { contextsApi } from '../api.js'
import type { ContextDocument } from '@dialocus/shared'

export function ContextLibrary() {
  const queryClient = useQueryClient()
  const [search, setSearch] = useState('')
  const [editing, setEditing] = useState<ContextDocument | null>(null)
  const [isCreating, setIsCreating] = useState(false)
  const [formTitle, setFormTitle] = useState('')
  const [formContent, setFormContent] = useState('')
  const [syncMessage, setSyncMessage] = useState('')

  const { data: contexts = [] } = useQuery({
    queryKey: ['contexts', search],
    queryFn: () => contextsApi.list(search || undefined),
  })

  const createMutation = useMutation({
    mutationFn: () => contextsApi.create({ title: formTitle, content: formContent }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['contexts'] })
      resetForm()
    },
  })

  const updateMutation = useMutation({
    mutationFn: () => contextsApi.update(editing!.id, { title: formTitle, content: formContent }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['contexts'] })
      resetForm()
    },
  })

  const deleteMutation = useMutation({
    mutationFn: contextsApi.delete,
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['contexts'] }),
  })

  const syncMutation = useMutation({
    mutationFn: contextsApi.sync,
    onSuccess: (data) => {
      setSyncMessage(`Synced to ${data.projects.length} project${data.projects.length === 1 ? '' : 's'}: ${data.projects.join(', ')}`)
      setTimeout(() => setSyncMessage(''), 4000)
    },
    onError: (err) => {
      setSyncMessage(`Sync failed: ${(err as Error).message}`)
      setTimeout(() => setSyncMessage(''), 4000)
    },
  })

  function resetForm() {
    setEditing(null)
    setIsCreating(false)
    setFormTitle('')
    setFormContent('')
  }

  function startEdit(ctx: ContextDocument) {
    setEditing(ctx)
    setIsCreating(false)
    setFormTitle(ctx.title)
    setFormContent(ctx.content)
  }

  function startCreate() {
    setIsCreating(true)
    setEditing(null)
    setFormTitle('')
    setFormContent('')
  }

  const showForm = isCreating || editing

  return (
    <div className="flex h-full">
      {/* List */}
      <div className="w-80 border-r border-gray-700 flex flex-col">
        <div className="p-3 border-b border-gray-700 space-y-2">
          <button
            onClick={() => syncMutation.mutate()}
            disabled={syncMutation.isPending}
            className="w-full text-sm border border-gray-600 text-gray-300 rounded px-3 py-1.5 hover:bg-gray-700/50 disabled:opacity-50"
          >
            {syncMutation.isPending ? 'Syncing...' : 'Sync Contexts'}
          </button>
          {syncMessage && (
            <div className="text-xs text-gray-400">{syncMessage}</div>
          )}
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search contexts..."
            className="w-full bg-gray-700 border border-gray-600 rounded px-3 py-1.5 text-sm text-white placeholder-gray-400 focus:outline-none focus:border-blue-500"
          />
        </div>

        <div className="flex-1 overflow-y-auto">
          {contexts.map((ctx) => (
            <div
              key={ctx.id}
              className={`group flex items-center justify-between px-3 py-2 cursor-pointer hover:bg-gray-800 ${
                editing?.id === ctx.id ? 'bg-gray-800' : ''
              }`}
              onClick={() => startEdit(ctx)}
            >
              <div className="truncate text-sm text-gray-200">{ctx.title}</div>
              <button
                onClick={(e) => {
                  e.stopPropagation()
                  if (confirm(`Delete "${ctx.title}"?`)) deleteMutation.mutate(ctx.id)
                }}
                className="hidden group-hover:block text-gray-400 hover:text-red-400 text-xs"
              >
                ✕
              </button>
            </div>
          ))}
          {contexts.length === 0 && (
            <div className="text-center text-gray-500 py-8 text-sm">No contexts found</div>
          )}
        </div>

        <div className="p-2 border-t border-gray-700">
          <button
            onClick={startCreate}
            className="w-full text-sm text-gray-400 hover:text-white px-3 py-2 rounded hover:bg-gray-700/50"
          >
            + New context
          </button>
        </div>
      </div>

      {/* Editor */}
      <div className="flex-1 flex flex-col">
        {showForm ? (
          <div className="flex flex-col h-full p-4 gap-3">
            <input
              type="text"
              value={formTitle}
              onChange={(e) => setFormTitle(e.target.value)}
              placeholder="Title"
              className="bg-gray-700 border border-gray-600 rounded px-3 py-2 text-sm text-white placeholder-gray-400 focus:outline-none focus:border-blue-500"
            />
            <textarea
              value={formContent}
              onChange={(e) => setFormContent(e.target.value)}
              placeholder="Context content (plain text)..."
              className="flex-1 bg-gray-700 border border-gray-600 rounded px-3 py-2 text-sm text-white placeholder-gray-400 resize-none focus:outline-none focus:border-blue-500"
            />
            <div className="flex gap-2">
              <button
                onClick={() => editing ? updateMutation.mutate() : createMutation.mutate()}
                disabled={!formTitle.trim()}
                className="px-4 py-2 bg-blue-600 text-white rounded text-sm font-medium hover:bg-blue-500 disabled:opacity-50"
              >
                {editing ? 'Save' : 'Create'}
              </button>
              <button
                onClick={resetForm}
                className="px-4 py-2 bg-gray-700 text-gray-300 rounded text-sm hover:bg-gray-600"
              >
                Cancel
              </button>
            </div>
          </div>
        ) : (
          <div className="flex items-center justify-center h-full text-gray-500 text-sm">
            Select a context to edit or create a new one
          </div>
        )}
      </div>
    </div>
  )
}
