import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { providerApi } from '../api.js'
import { useAppStore } from '../store.js'
import type { ProviderName } from '@dialocus/shared'

export function ProviderSwitcher() {
  const queryClient = useQueryClient()
  const setActiveProvider = useAppStore((s) => s.setActiveProvider)

  const { data } = useQuery({
    queryKey: ['provider'],
    queryFn: providerApi.get,
  })

  const mutation = useMutation({
    mutationFn: (provider: ProviderName) => providerApi.set(provider),
    onSuccess: (result) => {
      setActiveProvider(result.activeProvider)
      queryClient.invalidateQueries({ queryKey: ['provider'] })
    },
  })

  const current = data?.activeProvider ?? 'anthropic'
  const next: ProviderName = current === 'anthropic' ? 'openai' : 'anthropic'

  return (
    <button
      onClick={() => mutation.mutate(next)}
      className="w-full flex items-center justify-between text-xs px-2 py-1.5 rounded hover:bg-gray-700 text-gray-300"
    >
      <span>Provider</span>
      <span className={`font-medium ${current === 'anthropic' ? 'text-orange-400' : 'text-green-400'}`}>
        {current === 'anthropic' ? 'Anthropic' : 'OpenAI'}
      </span>
    </button>
  )
}
