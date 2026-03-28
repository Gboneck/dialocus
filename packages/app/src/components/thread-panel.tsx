import { useState } from 'react'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { Link, useParams, useNavigate } from '@tanstack/react-router'
import { threadsApi, contextsApi } from '../api.js'

export function ThreadPanel() {
  const params = useParams({ strict: false }) as { projectId: string }
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const [newTitle, setNewTitle] = useState('')
  const [isCreating, setIsCreating] = useState(false)
  const [selectedContextIds, setSelectedContextIds] = useState<string[]>([])
  const [showContextPicker, setShowContextPicker] = useState(false)
  const [contextSearch, setContextSearch] = useState('')

  const { data: threads = [] } = useQuery({
    queryKey: ['threads', params.projectId],
    queryFn: () => threadsApi.list(params.projectId),
    enabled: !!params.projectId,
  })

  const { data: allContexts = [] } = useQuery({
    queryKey: ['contexts'],
    queryFn: () => contextsApi.list(),
    enabled: isCreating,
  })

  const createMutation = useMutation({
    mutationFn: ({ title, contextIds }: { title: string; contextIds: string[] }) =>
      threadsApi.create(params.projectId, { title, contextIds: contextIds.length > 0 ? contextIds : undefined }),
    onSuccess: (thread) => {
      queryClient.invalidateQueries({ queryKey: ['threads', params.projectId] })
      setNewTitle('')
      setSelectedContextIds([])
      setShowContextPicker(false)
      setContextSearch('')
      setIsCreating(false)
      navigate({
        to: '/projects/$projectId/threads/$threadId',
        params: { projectId: params.projectId, threadId: thread.id },
      })
    },
  })

  const deleteMutation = useMutation({
    mutationFn: threadsApi.delete,
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['threads', params.projectId] })
    },
  })

  function toggleContext(id: string) {
    setSelectedContextIds((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id],
    )
  }

  const filteredContexts = allContexts.filter(
    (c) =>
      !contextSearch ||
      c.title.toLowerCase().includes(contextSearch.toLowerCase()),
  )

  return (
    <div className="flex flex-col h-full">
      <div className="p-4 border-b border-gray-700">
        <h2 className="text-lg font-semibold text-white">Threads</h2>
      </div>

      <div className="flex-1 overflow-y-auto p-2">
        {threads.map((thread) => (
          <div
            key={thread.id}
            className="group flex items-center justify-between rounded px-3 py-2 text-sm hover:bg-gray-800 cursor-pointer"
          >
            <Link
              to="/projects/$projectId/threads/$threadId"
              params={{ projectId: params.projectId, threadId: thread.id }}
              className="flex-1 truncate text-gray-200 flex items-center gap-2"
            >
              <span className="mr-2">{thread.engineerMode ? '🔧' : '💬'}</span>
              <span className="truncate">{thread.title}</span>
              {thread.contextIds && thread.contextIds.length > 0 && (
                <span
                  className="flex-shrink-0 text-[10px] bg-blue-500/20 text-blue-400 rounded px-1"
                  title={`${thread.contextIds.length} context${thread.contextIds.length === 1 ? '' : 's'} attached`}
                >
                  {thread.contextIds.length}ctx
                </span>
              )}
            </Link>
            <button
              onClick={(e) => {
                e.stopPropagation()
                if (confirm(`Delete "${thread.title}"?`)) {
                  deleteMutation.mutate(thread.id)
                }
              }}
              className="hidden group-hover:block text-gray-400 hover:text-red-400 text-xs"
            >
              ✕
            </button>
          </div>
        ))}

        {threads.length === 0 && (
          <div className="text-center text-gray-500 py-8 text-sm">No threads yet</div>
        )}
      </div>

      <div className="p-2 border-t border-gray-700">
        {isCreating ? (
          <div className="space-y-2">
            <form
              onSubmit={(e) => {
                e.preventDefault()
                if (newTitle.trim()) {
                  createMutation.mutate({
                    title: newTitle.trim(),
                    contextIds: selectedContextIds,
                  })
                }
              }}
              className="flex gap-1"
            >
              <input
                type="text"
                value={newTitle}
                onChange={(e) => setNewTitle(e.target.value)}
                placeholder="Thread title"
                className="flex-1 bg-gray-700 border border-gray-600 rounded px-2 py-1 text-sm text-white placeholder-gray-400 focus:outline-none focus:border-blue-500"
                autoFocus
              />
              <button type="submit" className="text-green-400 hover:text-green-300 text-sm px-2">
                ✓
              </button>
              <button
                type="button"
                onClick={() => {
                  setIsCreating(false)
                  setNewTitle('')
                  setSelectedContextIds([])
                  setShowContextPicker(false)
                  setContextSearch('')
                }}
                className="text-gray-400 hover:text-white text-sm px-2"
              >
                ✕
              </button>
            </form>

            <button
              type="button"
              onClick={() => setShowContextPicker(!showContextPicker)}
              className="text-xs text-gray-500 hover:text-gray-300 px-1"
            >
              {showContextPicker ? '- Hide contexts' : '+ Add contexts'}
              {selectedContextIds.length > 0 && (
                <span className="ml-1 text-blue-400">({selectedContextIds.length} selected)</span>
              )}
            </button>

            {showContextPicker && (
              <div className="bg-gray-800 border border-gray-700 rounded p-2 space-y-1.5">
                <input
                  type="text"
                  value={contextSearch}
                  onChange={(e) => setContextSearch(e.target.value)}
                  placeholder="Search contexts..."
                  className="w-full bg-gray-700 border border-gray-600 rounded px-2 py-1 text-xs text-white placeholder-gray-400 focus:outline-none focus:border-blue-500"
                />
                <div className="max-h-40 overflow-y-auto space-y-0.5">
                  {filteredContexts.map((ctx) => (
                    <label
                      key={ctx.id}
                      className="flex items-center gap-2 px-2 py-1 rounded hover:bg-gray-700 cursor-pointer"
                    >
                      <input
                        type="checkbox"
                        checked={selectedContextIds.includes(ctx.id)}
                        onChange={() => toggleContext(ctx.id)}
                        className="rounded border-gray-500"
                      />
                      <span className="text-xs text-gray-200 truncate">{ctx.title}</span>
                    </label>
                  ))}
                  {filteredContexts.length === 0 && (
                    <p className="text-xs text-gray-500 py-1">No contexts found</p>
                  )}
                </div>
              </div>
            )}
          </div>
        ) : (
          <button
            onClick={() => setIsCreating(true)}
            className="w-full text-sm text-gray-400 hover:text-white px-3 py-2 rounded hover:bg-gray-700/50"
          >
            + New thread
          </button>
        )}
      </div>
    </div>
  )
}
