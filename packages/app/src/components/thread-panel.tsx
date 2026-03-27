import { useState } from 'react'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { Link, useParams, useNavigate } from '@tanstack/react-router'
import { threadsApi } from '../api.js'

export function ThreadPanel() {
  const params = useParams({ strict: false }) as { projectId: string }
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const [newTitle, setNewTitle] = useState('')
  const [isCreating, setIsCreating] = useState(false)

  const { data: threads = [] } = useQuery({
    queryKey: ['threads', params.projectId],
    queryFn: () => threadsApi.list(params.projectId),
    enabled: !!params.projectId,
  })

  const createMutation = useMutation({
    mutationFn: (title: string) => threadsApi.create(params.projectId, { title }),
    onSuccess: (thread) => {
      queryClient.invalidateQueries({ queryKey: ['threads', params.projectId] })
      setNewTitle('')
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
              className="flex-1 truncate text-gray-200"
            >
              <span className="mr-2">{thread.engineerMode ? '🔧' : '💬'}</span>
              {thread.title}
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
          <form
            onSubmit={(e) => {
              e.preventDefault()
              if (newTitle.trim()) createMutation.mutate(newTitle.trim())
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
              onClick={() => { setIsCreating(false); setNewTitle('') }}
              className="text-gray-400 hover:text-white text-sm px-2"
            >
              ✕
            </button>
          </form>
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
