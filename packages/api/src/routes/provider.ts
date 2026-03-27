import type { FastifyInstance } from 'fastify'
import { ProviderNameSchema } from '@dialocus/shared'
import { getActiveProviderName, setActiveProvider } from '../providers/registry.js'

export function registerProviderRoutes({ app }: { app: FastifyInstance }): void {
  app.get('/api/settings/provider', async () => {
    return { activeProvider: getActiveProviderName() }
  })

  app.put('/api/settings/provider', async (req) => {
    const { activeProvider } = req.body as { activeProvider: string }
    const name = ProviderNameSchema.parse(activeProvider)
    setActiveProvider({ name })
    return { activeProvider: name }
  })
}
