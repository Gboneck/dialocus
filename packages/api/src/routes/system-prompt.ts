import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import { getDb } from '../db.js'

const SETTINGS_KEY = 'system-prompt'

function col() {
  return getDb().collection('settings')
}

export async function getGlobalSystemPrompt(): Promise<string> {
  const doc = await col().findOne({ key: SETTINGS_KEY })
  return doc?.prompt ?? ''
}

export function registerSystemPromptRoutes({ app }: { app: FastifyInstance }): void {
  app.get('/api/settings/system-prompt', async () => {
    const doc = await col().findOne({ key: SETTINGS_KEY })
    return { prompt: doc?.prompt ?? '' }
  })

  app.put('/api/settings/system-prompt', async (req) => {
    const { prompt } = z.object({ prompt: z.string() }).parse(req.body)
    await col().updateOne(
      { key: SETTINGS_KEY },
      { $set: { key: SETTINGS_KEY, prompt } },
      { upsert: true },
    )
    return { prompt }
  })
}
