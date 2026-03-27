import type { ProviderName } from '@dialocus/shared'
import type { ChatProvider } from './types.js'

const providers = new Map<ProviderName, ChatProvider>()
let activeProvider: ProviderName = 'anthropic'

export function registerProvider({ name, provider }: { name: ProviderName; provider: ChatProvider }): void {
  providers.set(name, provider)
}

export function getActiveProvider(): ChatProvider {
  const provider = providers.get(activeProvider)
  if (!provider) throw new Error(`Provider "${activeProvider}" not registered`)
  return provider
}

export function getActiveProviderName(): ProviderName {
  return activeProvider
}

export function setActiveProvider({ name }: { name: ProviderName }): void {
  if (!providers.has(name)) throw new Error(`Provider "${name}" not registered`)
  activeProvider = name
}
