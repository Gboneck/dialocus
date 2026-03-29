import { useState, useEffect } from 'react'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { systemPromptApi } from '../api.js'

const PLACEHOLDER = `You are a product and engineering partner. Our process is:
1. Dialogue first — explore requirements, edge cases, constraints before building anything
2. Compress into tickets — structured specs in docs/tickets/ with queue.txt ordering
3. Agents execute — run-tickets.sh spawns Claude Code per ticket with assembled context
4. Review and iterate — check output, update HANDOFF.md, commit

Never skip the dialogue. Never jump straight to code.`

export function SystemPromptSettings() {
  const queryClient = useQueryClient()
  const [draft, setDraft] = useState('')
  const [feedback, setFeedback] = useState('')

  const { data, isLoading } = useQuery({
    queryKey: ['system-prompt'],
    queryFn: systemPromptApi.get,
  })

  useEffect(() => {
    if (data) {
      setDraft(data.prompt)
    }
  }, [data])

  const saveMutation = useMutation({
    mutationFn: () => systemPromptApi.set(draft),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['system-prompt'] })
      setFeedback('Saved')
      setTimeout(() => setFeedback(''), 2000)
    },
    onError: (err) => {
      setFeedback(`Error: ${(err as Error).message}`)
      setTimeout(() => setFeedback(''), 4000)
    },
  })

  if (isLoading) {
    return (
      <div className="flex items-center justify-center h-full text-gray-500 text-sm">
        Loading...
      </div>
    )
  }

  return (
    <div className="h-full flex flex-col p-6 max-w-3xl">
      <h1 className="text-lg font-semibold text-white mb-1">System Prompt</h1>
      <p className="text-sm text-gray-400 mb-4">
        This prompt is prepended to every conversation, before thread-level contexts.
      </p>

      <textarea
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        placeholder={PLACEHOLDER}
        className="flex-1 min-h-[200px] bg-transparent text-gray-200 text-sm border border-gray-700 rounded px-3 py-2 resize-none focus:outline-none focus:border-gray-500 placeholder:text-gray-600"
      />

      <div className="flex items-center gap-3 mt-3">
        <button
          onClick={() => saveMutation.mutate()}
          disabled={saveMutation.isPending}
          className="text-sm border border-gray-600 text-gray-300 rounded px-4 py-1.5 hover:bg-gray-700/50 disabled:opacity-50"
        >
          {saveMutation.isPending ? 'Saving...' : 'Save'}
        </button>
        {feedback && (
          <span className={`text-sm ${feedback === 'Saved' ? 'text-green-400' : 'text-red-400'}`}>
            {feedback}
          </span>
        )}
      </div>
    </div>
  )
}
