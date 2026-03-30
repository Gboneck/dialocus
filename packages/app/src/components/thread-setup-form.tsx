import { useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useParams, useNavigate } from '@tanstack/react-router'
import { threadsApi } from '../api.js'
import type { Mode } from '@dialocus/shared'

export function ThreadSetupForm() {
  const params = useParams({ strict: false }) as { projectId: string }
  const navigate = useNavigate()
  const queryClient = useQueryClient()

  const [title, setTitle] = useState('')
  const [mode, setMode] = useState<Mode>('tech-lead')

  const createMutation = useMutation({
    mutationFn: () =>
      threadsApi.create(params.projectId, {
        title: title.trim(),
        mode,
      }),
    onSuccess: (thread) => {
      queryClient.invalidateQueries({ queryKey: ['threads', params.projectId] })
      navigate({
        to: '/projects/$projectId/threads/$threadId',
        params: { projectId: params.projectId, threadId: thread.id },
      })
    },
  })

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

          {/* Mode selection */}
          <div className="mt-6">
            <label className="block text-sm text-gray-300 mb-2">Mode</label>
            <div className="flex gap-3">
              <button
                type="button"
                onClick={() => setMode('tech-lead')}
                className={`flex-1 px-4 py-3 rounded-md border text-sm font-medium transition-colors ${
                  mode === 'tech-lead'
                    ? 'border-green-500 bg-green-500/10 text-green-400'
                    : 'border-gray-600 text-gray-400 hover:border-gray-500'
                }`}
              >
                <div className="font-medium">Tech Lead</div>
                <div className="text-xs mt-1 opacity-70">Full tools — read, write, execute</div>
              </button>
              <button
                type="button"
                onClick={() => setMode('product-design')}
                className={`flex-1 px-4 py-3 rounded-md border text-sm font-medium transition-colors ${
                  mode === 'product-design'
                    ? 'border-purple-500 bg-purple-500/10 text-purple-400'
                    : 'border-gray-600 text-gray-400 hover:border-gray-500'
                }`}
              >
                <div className="font-medium">Product Design</div>
                <div className="text-xs mt-1 opacity-70">Read-only — specs and decisions</div>
              </button>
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
