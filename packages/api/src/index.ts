import 'dotenv/config'
import Fastify from 'fastify'
import cors from '@fastify/cors'
import { connectDb, closeDb } from './db.js'
import { registerProjectRoutes } from './routes/projects.js'
import { registerThreadRoutes } from './routes/threads.js'
import { registerChatRoutes, stopAllChatProcesses } from './routes/chat.js'
import { registerGlobalConfigRoutes } from './routes/global-config.js'
import { registerSyncRoutes } from './routes/sync.js'
import { registerServerRoutes, stopAllDevServers } from './routes/server.js'

const port = parseInt(process.env.PORT ?? '3061', 10)

const app = Fastify({ logger: true })

async function start() {
  await app.register(cors, { origin: true })
  await connectDb()

  app.get('/api/health', async () => ({ status: 'ok' }))

  registerProjectRoutes({ app })
  registerThreadRoutes({ app })
  registerChatRoutes({ app })
  registerGlobalConfigRoutes({ app })
  registerSyncRoutes({ app })
  registerServerRoutes({ app })

  await app.listen({ port, host: '0.0.0.0' })
  console.log(`Dialocus API running on port ${port}`)
}

async function shutdown() {
  stopAllChatProcesses()
  stopAllDevServers()
  await app.close()
  await closeDb()
  process.exit(0)
}

process.on('SIGINT', shutdown)
process.on('SIGTERM', shutdown)

start().catch((err) => {
  console.error(err)
  process.exit(1)
})
