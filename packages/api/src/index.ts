import 'dotenv/config'
import Fastify from 'fastify'
import cors from '@fastify/cors'
import websocket from '@fastify/websocket'
import multipart from '@fastify/multipart'
import { connectDb, closeDb } from './db.js'
import { connectRedis, closeRedis } from './redis.js'
import { registerProjectRoutes } from './routes/projects.js'
import { registerThreadRoutes } from './routes/threads.js'
import { registerChatRoutes } from './routes/chat.js'
import { registerGlobalConfigRoutes } from './routes/global-config.js'
import { registerSyncRoutes } from './routes/sync.js'
import { registerServerRoutes, stopAllDevServers } from './routes/server.js'
import { registerSecretsRoutes } from './routes/secrets.js'
import { registerDeployRoutes } from './routes/deploy.js'
import { registerProvisioningRoutes } from './routes/provisioning.js'
import { registerBootstrapRoutes } from './routes/bootstrap.js'
import { registerProposalRoutes } from './routes/proposals.js'
import { registerGitRoutes } from './routes/git.js'
import { registerTranscribeRoutes } from './routes/transcribe.js'
import { registerModelRoutes } from './routes/models.js'
import { registerWsRoutes } from './ws.js'
import { stopAllChatProcesses } from './claude-runner.js'
import { backfillProjectSlugs, backfillProjectGithubRepos } from './project-paths.js'
import { migrateLocalSecretsToDb } from './secrets-migrate.js'

const port = parseInt(process.env.PORT ?? '3061', 10)

const app = Fastify({ logger: true })

async function start() {
  await app.register(cors, { origin: true })
  await app.register(websocket)
  await app.register(multipart)
  await connectDb()
  await connectRedis()

  // One-time backfills (run once per startup; no-op when nothing is missing).
  // Slugs first (per-machine directory resolution), then the GitHub repo identity
  // recovered from each host's checkout — the latter relies on slug resolution.
  await backfillProjectSlugs()
  await backfillProjectGithubRepos()

  // Move any per-machine local secrets files into the encrypted shared DB (T-072).
  // Idempotent; skips with a WARN when DIALOCUS_SECRETS_KEY is unset.
  await migrateLocalSecretsToDb()

  app.get('/api/health', async () => ({ status: 'ok' }))

  registerProjectRoutes({ app })
  registerThreadRoutes({ app })
  registerChatRoutes({ app })
  registerGlobalConfigRoutes({ app })
  registerSyncRoutes({ app })
  registerServerRoutes({ app })
  registerSecretsRoutes({ app })
  registerDeployRoutes({ app })
  registerProvisioningRoutes({ app })
  registerBootstrapRoutes({ app })
  registerProposalRoutes({ app })
  registerGitRoutes({ app })
  registerTranscribeRoutes({ app })
  registerModelRoutes({ app })
  registerWsRoutes({ app })

  await app.listen({ port, host: '0.0.0.0' })
  console.log(`Dialocus API running on port ${port}`)
}

async function shutdown() {
  stopAllChatProcesses()
  stopAllDevServers()
  await app.close()
  await closeRedis()
  await closeDb()
  process.exit(0)
}

process.on('SIGINT', shutdown)
process.on('SIGTERM', shutdown)

start().catch((err) => {
  console.error(err)
  process.exit(1)
})
