import type { FastifyInstance } from 'fastify'
import { GlobalConfigSchema, UpdateGlobalConfigSchema } from '@dialocus/shared'
import type { GlobalConfig } from '@dialocus/shared'
import { getDb } from '../db.js'

function col() {
  return getDb().collection('global_config')
}

// Read the singleton config through the schema so every field's `.default(...)`
// backfills. A doc persisted before a field existed (e.g. the T-059 `projectsRoot`
// / Atlas fields) comes back from Mongo missing that field; parsing fills it in so
// downstream code never sees `undefined`. The no-doc case parses an empty object,
// yielding the same all-defaults config.
async function getConfig(): Promise<GlobalConfig> {
  const doc = await col().findOne({ _key: 'singleton' })
  const stored = doc ? (() => { const { _id, _key, ...rest } = doc; return rest })() : {}
  return GlobalConfigSchema.parse({ updatedAt: new Date().toISOString(), ...stored })
}

export function registerGlobalConfigRoutes({ app }: { app: FastifyInstance }): void {
  app.get('/api/config', async () => {
    return getConfig()
  })

  app.put('/api/config', async (req) => {
    const input = UpdateGlobalConfigSchema.parse(req.body)
    const update = { ...input, updatedAt: new Date().toISOString() }
    await col().updateOne(
      { _key: 'singleton' },
      { $set: update },
      { upsert: true },
    )
    return getConfig()
  })
}

export { getConfig }
