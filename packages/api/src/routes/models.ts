import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import { MODEL_SUGGESTIONS } from '@dialocus/shared'
import { probeAvailableModels } from '../claude-runner.js'
import { dialocusRoot } from './server.js'

// The response the model picker's dialog fetches when it opens. `source` tells the
// UI which of the three lists it's looking at: a live answer, the remembered one, or
// the static defaults. This endpoint NEVER errors the UI: a failed probe returns the
// cached list if there is one, else the fallback.
export type ModelsResponse = { models: string[]; source: 'probe' | 'cache' | 'fallback' }

const ModelsQuerySchema = z.object({ refresh: z.string().optional() })

// `probe` is a seam so the route can be unit-tested with a failing probe without a
// live `claude` spawn. Production passes the real probeAvailableModels.
export function registerModelRoutes(
  { app, probe = probeAvailableModels }: {
    app: FastifyInstance
    probe?: (args: { cwd: string }) => Promise<string[]>
  },
): void {
  // The last successful probe, remembered for the life of the process (T-105 —
  // reversing T-093's no-cache design, which made every dialog-open pay a seconds-long
  // haiku probe). The list changes rarely, so a restart-clears-it cache is enough, and
  // `?refresh=1` is the escape hatch for a model that ships mid-session. Held in the
  // closure rather than at module scope so test instances stay isolated.
  let cachedModels: string[] | null = null

  // Cache hit → serve it. Miss, or an explicit refresh → probe. A probe failure never
  // writes or clears the cache: with a cached list we keep serving it, otherwise the
  // static suggestions so the picker always has something selectable. Because a failure
  // leaves the cache empty, a transient one doesn't stick — the next call re-probes.
  app.get('/api/models', async (req): Promise<ModelsResponse> => {
    const { refresh } = ModelsQuerySchema.parse(req.query)
    if (!refresh && cachedModels) return { models: cachedModels, source: 'cache' }

    try {
      const models = await probe({ cwd: dialocusRoot() })
      cachedModels = models
      return { models, source: 'probe' }
    } catch (err) {
      console.error('[models] probe failed:', err)
      if (cachedModels) return { models: cachedModels, source: 'cache' }
      return { models: [...MODEL_SUGGESTIONS], source: 'fallback' }
    }
  })
}
