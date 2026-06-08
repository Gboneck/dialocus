import type { FastifyInstance } from 'fastify'
import { UpdateGlobalConfigSchema } from '@dialocus/shared'
import type { GlobalConfig } from '@dialocus/shared'
import { getDb } from '../db.js'

function col() {
  return getDb().collection('global_config')
}

async function getConfig(): Promise<GlobalConfig> {
  const doc = await col().findOne({ _key: 'singleton' })
  if (!doc) {
    return {
      claudeMdTemplate: '',
      frontendMd: '',
      backendMd: '',
      deploymentMd: '',
      testSetupInstructionsMd: '',
      tools: [],
      projectsRoot: '~/workspace',
      atlasProjectId: '',
      atlasClusterName: '',
      updatedAt: new Date().toISOString(),
    }
  }
  const { _id, _key, ...config } = doc
  return config as unknown as GlobalConfig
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
