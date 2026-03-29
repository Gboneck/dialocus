import { useState, useEffect } from 'react'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { systemPromptApi, providerApi } from '../api.js'
import { useAppStore } from '../store.js'
import type { ProviderName } from '@dialocus/shared'

const PLACEHOLDER = `You are a product and engineering partner. Our process is:
1. Dialogue first — explore requirements, edge cases, constraints before building anything
2. Compress into tickets — structured specs in docs/tickets/ with queue.txt ordering
3. Agents execute — run-tickets.sh spawns Claude Code per ticket with assembled context
4. Review and iterate — check output, update HANDOFF.md, commit

Never skip the dialogue. Never jump straight to code.`

function SystemPromptSection() {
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
    return <p className="text-sm text-gray-500">Loading...</p>
  }

  return (
    <section>
      <h2 className="text-base font-medium text-white mt-10 mb-1">System Prompt</h2>
      <p className="text-sm text-gray-400 mb-4">
        Prepended to every conversation, before thread-level contexts.
      </p>

      <textarea
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        placeholder={PLACEHOLDER}
        className="w-full min-h-[200px] bg-transparent text-gray-200 text-sm border border-gray-700 rounded px-3 py-2 resize-none focus:outline-none focus:border-gray-500 placeholder:text-gray-600"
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
    </section>
  )
}

function ProviderSection() {
  const queryClient = useQueryClient()
  const setActiveProvider = useAppStore((s) => s.setActiveProvider)
  const [feedback, setFeedback] = useState('')

  const { data } = useQuery({
    queryKey: ['provider'],
    queryFn: providerApi.get,
  })

  const mutation = useMutation({
    mutationFn: (provider: ProviderName) => providerApi.set(provider),
    onSuccess: (result) => {
      setActiveProvider(result.activeProvider)
      queryClient.invalidateQueries({ queryKey: ['provider'] })
      setFeedback(`Switched to ${result.activeProvider === 'anthropic' ? 'Anthropic' : 'OpenAI'}`)
      setTimeout(() => setFeedback(''), 2000)
    },
    onError: (err) => {
      setFeedback(`Error: ${(err as Error).message}`)
      setTimeout(() => setFeedback(''), 4000)
    },
  })

  const current = data?.activeProvider ?? 'anthropic'

  return (
    <section>
      <h2 className="text-base font-medium text-white mt-10 mb-1">Provider</h2>
      <p className="text-sm text-gray-400 mb-4">
        Which LLM provider to use for conversations.
      </p>

      <div className="flex items-center gap-3">
        <button
          onClick={() => mutation.mutate('anthropic')}
          disabled={mutation.isPending}
          className={`text-sm border rounded px-4 py-1.5 disabled:opacity-50 ${
            current === 'anthropic'
              ? 'border-orange-500 text-orange-400'
              : 'border-gray-600 text-gray-300 hover:bg-gray-700/50'
          }`}
        >
          Anthropic
        </button>
        <button
          onClick={() => mutation.mutate('openai')}
          disabled={mutation.isPending}
          className={`text-sm border rounded px-4 py-1.5 disabled:opacity-50 ${
            current === 'openai'
              ? 'border-green-500 text-green-400'
              : 'border-gray-600 text-gray-300 hover:bg-gray-700/50'
          }`}
        >
          OpenAI
        </button>
      </div>
      {feedback && (
        <span className={`text-sm mt-2 block ${feedback.startsWith('Error') ? 'text-red-400' : 'text-green-400'}`}>
          {feedback}
        </span>
      )}
    </section>
  )
}

export function GlobalSettings() {
  return (
    <div className="h-full overflow-y-auto p-6 max-w-3xl">
      <h1 className="text-lg font-semibold text-white">Settings</h1>

      <SystemPromptSection />
      <ProviderSection />
    </div>
  )
}
