import { useState } from 'react'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { useParams, useNavigate } from '@tanstack/react-router'
import { threadsApi, contextsApi } from '../api.js'

export function ThreadSetupForm() {
  const params = useParams({ strict: false }) as { projectId: string }
  const navigate = useNavigate()
  const queryClient = useQueryClient()

  const [title, setTitle] = useState('')
  const [selectedContextIds, setSelectedContextIds] = useState<string[]>([])
  const [contextSearch, setContextSearch] = useState('')

  const { data: allContexts = [] } = useQuery({
    queryKey: ['contexts'],
    queryFn: () => contextsApi.list(),
  })

  const createMutation = useMutation({
    mutationFn: () =>
      threadsApi.create(params.projectId, {
        title: title.trim(),
        contextIds: selectedContextIds.length > 0 ? selectedContextIds : undefined,
      }),
    onSuccess: (thread) => {
      queryClient.invalidateQueries({ queryKey: ['threads', params.projectId] })
      navigate({
        to: '/projects/$projectId/threads/$threadId',
        params: { projectId: params.projectId, threadId: thread.id },
      })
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

  const canSubmit = title.trim().length > 0 && !createMutation.isPending

  return (
    <div className="flex items-center justify-center h-full">
      <div className="w-full max-w-lg">
        <h1 className="text-xl font-semibold text-white mb-8">New Thread</h1>

        <form
          onSubmit={(e) => {
            e.preventDefault()
            if (canSubmit) createMutation.mutate()
          }}
        >
          {/* Thread name */}
          <label className="block text-sm text-gray-300 mb-1.5">Thread name</label>
          <input
            type="text"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder="What are you working on?"
            className="w-full bg-transparent border border-gray-600 rounded-md px-3 py-2 text-sm text-white placeholder-gray-500 focus:outline-none focus:border-blue-500"
            autoFocus
          />

          {/* Context selection */}
          <div className="mt-8">
            <label className="block text-sm text-gray-300 mb-1.5">
              Contexts
              {selectedContextIds.length > 0 && (
                <span className="ml-2 text-xs text-blue-400">
                  {selectedContextIds.length} selected
                </span>
              )}
            </label>

            <input
              type="text"
              value={contextSearch}
              onChange={(e) => setContextSearch(e.target.value)}
              placeholder="Search contexts..."
              className="w-full bg-transparent border border-gray-600 rounded-md px-3 py-2 text-sm text-white placeholder-gray-500 focus:outline-none focus:border-blue-500 mb-3"
            />

            <div className="max-h-48 overflow-y-auto space-y-0.5">
              {filteredContexts.map((ctx) => (
                <label
                  key={ctx.id}
                  className="flex items-center gap-2.5 px-2 py-1.5 rounded hover:bg-gray-700/50 cursor-pointer"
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
                <p className="text-sm text-gray-500 py-2 px-2">No contexts match your search</p>
              )}
              {allContexts.length === 0 && (
                <p className="text-sm text-gray-500 py-2 px-2">No contexts created yet</p>
              )}
            </div>
          </div>

          {/* Error */}
          {createMutation.isError && (
            <p className="mt-4 text-sm text-red-400">
              {createMutation.error?.message ?? 'Failed to create thread'}
            </p>
          )}

          {/* Submit */}
          <button
            type="submit"
            disabled={!canSubmit}
            className="mt-8 w-full bg-blue-600 hover:bg-blue-500 disabled:opacity-40 disabled:cursor-not-allowed text-white text-sm font-medium rounded-md px-4 py-2.5 transition-colors"
          >
            {createMutation.isPending ? 'Creating...' : 'Create Thread'}
          </button>
        </form>
      </div>
    </div>
  )
}
