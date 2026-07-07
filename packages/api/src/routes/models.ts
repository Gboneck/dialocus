import type { FastifyInstance } from 'fastify'
import { MODEL_SUGGESTIONS } from '@dialocus/shared'
import { probeAvailableModels } from '../claude-runner.js'
import { dialocusRoot } from './server.js'

// The response the model picker's dialog fetches when it opens. `source` lets the
// UI tell the user when it's looking at the static fallback rather than the live
// list. This endpoint NEVER errors the UI: a failed probe returns the fallback.
export type ModelsResponse = { models: string[]; source: 'probe' | 'fallback' }

// `probe` is a seam so the route can be unit-tested with a failing probe without a
// live `claude` spawn. Production passes the real probeAvailableModels.
export function registerModelRoutes(
  { app, probe = probeAvailableModels }: {
    app: FastifyInstance
    probe?: (args: { cwd: string }) => Promise<string[]>
  },
): void {
  // Ask Claude for the live list on every call (no cache — each dialog-open pays
  // one cheap haiku probe). On any failure fall back to the static suggestions so
  // the picker always has something selectable.
  app.get('/api/models', async (): Promise<ModelsResponse> => {
    try {
      const models = await probe({ cwd: dialocusRoot() })
      return { models, source: 'probe' }
    } catch (err) {
      console.error('[models] probe failed, returning fallback:', err)
      return { models: [...MODEL_SUGGESTIONS], source: 'fallback' }
    }
  })
}
