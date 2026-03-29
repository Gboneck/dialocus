import { useState, useEffect } from 'react'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { threadsApi, contextsApi, projectsApi } from '../api.js'

interface ThreadSettingsProps {
  threadId: string
  projectId: string
  onClose: () => void
}

export function ThreadSettings({ threadId, projectId, onClose }: ThreadSettingsProps) {
  const queryClient = useQueryClient()

  const { data: thread } = useQuery({
    queryKey: ['thread', threadId],
    queryFn: () => threadsApi.get(threadId),
  })

  const { data: project } = useQuery({
    queryKey: ['project', projectId],
    queryFn: () => projectsApi.get(projectId),
  })

  const { data: allContexts = [] } = useQuery({
    queryKey: ['contexts'],
    queryFn: () => contextsApi.list(),
  })

  const [title, setTitle] = useState('')
  const [engineerMode, setEngineerMode] = useState(false)
  const [selectedContextIds, setSelectedContextIds] = useState<string[]>([])
  const [contextSearch, setContextSearch] = useState('')
  const [saveStatus, setSaveStatus] = useState<'idle' | 'saving' | 'saved' | 'error'>('idle')

  // Sync local state when thread data loads
  useEffect(() => {
    if (thread) {
      setTitle(thread.title)
      setEngineerMode(thread.engineerMode)
      setSelectedContextIds(thread.contextIds ?? [])
    }
  }, [thread])

  const updateMutation = useMutation({
    mutationFn: () =>
      threadsApi.update(threadId, {
        title: title.trim(),
        engineerMode,
        contextIds: selectedContextIds,
      }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['thread', threadId] })
      queryClient.invalidateQueries({ queryKey: ['threads', projectId] })
      setSaveStatus('saved')
      setTimeout(() => setSaveStatus('idle'), 2000)
    },
    onError: () => {
      setSaveStatus('error')
      setTimeout(() => setSaveStatus('idle'), 3000)
    },
  })

  function toggleContext(id: string) {
    setSelectedContextIds((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id],
    )
  }

  const filteredContexts = allContexts.filter(
    (c) => !contextSearch || c.title.toLowerCase().includes(contextSearch.toLowerCase()),
  )

  const hasWorkingDirectory = !!project?.workingDirectory

  if (!thread) return null

  return (
    <div className="border-b border-gray-700 px-6 py-5">
      <div className="max-w-3xl mx-auto">
        <div className="flex items-center justify-between mb-5">
          <h2 className="text-sm font-medium text-gray-300">Thread Settings</h2>
          <button
            onClick={onClose}
            className="text-gray-500 hover:text-white text-sm"
          >
            ✕
          </button>
        </div>

        {/* Thread name */}
        <label className="block text-xs text-gray-400 mb-1">Name</label>
        <input
          type="text"
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          className="w-full bg-transparent border border-gray-600 rounded-md px-3 py-1.5 text-sm text-white placeholder-gray-500 focus:outline-none focus:border-blue-500"
        />

        {/* Engineer mode toggle */}
        {hasWorkingDirectory && (
          <div className="mt-4">
            <label className="flex items-center gap-2.5 cursor-pointer">
              <button
                type="button"
                role="switch"
                aria-checked={engineerMode}
                onClick={() => setEngineerMode(!engineerMode)}
                className={`relative inline-flex h-5 w-9 items-center rounded-full transition-colors ${
                  engineerMode ? 'bg-blue-600' : 'bg-gray-600'
                }`}
              >
                <span
                  className={`inline-block h-3.5 w-3.5 rounded-full bg-white transition-transform ${
                    engineerMode ? 'translate-x-[18px]' : 'translate-x-[3px]'
                  }`}
                />
              </button>
              <span className="text-sm text-gray-300">Engineer mode</span>
            </label>
          </div>
        )}

        {/* Context selection */}
        <div className="mt-5">
          <label className="block text-xs text-gray-400 mb-1">
            Contexts
            {selectedContextIds.length > 0 && (
              <span className="ml-1.5 text-blue-400">
                ({selectedContextIds.length})
              </span>
            )}
          </label>

          <input
            type="text"
            value={contextSearch}
            onChange={(e) => setContextSearch(e.target.value)}
            placeholder="Search contexts..."
            className="w-full bg-transparent border border-gray-600 rounded-md px-3 py-1.5 text-sm text-white placeholder-gray-500 focus:outline-none focus:border-blue-500 mb-2"
          />

          <div className="max-h-36 overflow-y-auto space-y-0.5">
            {filteredContexts.map((ctx) => (
              <label
                key={ctx.id}
                className="flex items-center gap-2.5 px-2 py-1 rounded hover:bg-gray-700/50 cursor-pointer"
              >
                <input
                  type="checkbox"
                  checked={selectedContextIds.includes(ctx.id)}
                  onChange={() => toggleContext(ctx.id)}
                  className="rounded border-gray-500"
                />
                <span className="text-sm text-gray-200">{ctx.title}</span>
              </label>
            ))}
            {filteredContexts.length === 0 && allContexts.length > 0 && (
              <p className="text-sm text-gray-500 py-1 px-2">No contexts match</p>
            )}
            {allContexts.length === 0 && (
              <p className="text-sm text-gray-500 py-1 px-2">No contexts created yet</p>
            )}
          </div>
        </div>

        {/* Save */}
        <div className="mt-5 flex items-center gap-3">
          <button
            onClick={() => {
              setSaveStatus('saving')
              updateMutation.mutate()
            }}
            disabled={!title.trim() || updateMutation.isPending}
            className="bg-transparent border border-gray-600 hover:border-gray-500 disabled:opacity-40 disabled:cursor-not-allowed text-white text-sm rounded-md px-4 py-1.5 transition-colors"
          >
            {updateMutation.isPending ? 'Saving...' : 'Save'}
          </button>
          {saveStatus === 'saved' && (
            <span className="text-xs text-green-400">Saved</span>
          )}
          {saveStatus === 'error' && (
            <span className="text-xs text-red-400">
              {updateMutation.error?.message ?? 'Failed to save'}
            </span>
          )}
        </div>
      </div>
    </div>
  )
}
