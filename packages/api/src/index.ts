import 'dotenv/config'
import Fastify from 'fastify'
import cors from '@fastify/cors'
import { connectDb, closeDb } from './db.js'
import { registerProjectRoutes } from './routes/projects.js'
import { registerThreadRoutes } from './routes/threads.js'
import { registerMessageRoutes } from './routes/messages.js'
import { registerContextRoutes } from './routes/contexts.js'
import { registerProviderRoutes } from './routes/provider.js'
import { registerEventRoutes } from './routes/events.js'
import { registerServerRoutes, stopAllServerProcesses } from './routes/server.js'
import { registerTicketRoutes, stopAllTicketProcesses } from './routes/tickets.js'
import { registerSystemPromptRoutes } from './routes/system-prompt.js'
import { registerAnthropicProvider } from './providers/anthropic.js'
import { registerOpenAIProvider } from './providers/openai.js'
import { startScreenshotWatcher, stopScreenshotWatcher } from './screenshot-watcher.js'

const port = parseInt(process.env.PORT ?? '3061', 10)

const app = Fastify({ logger: true })

async function start() {
  await app.register(cors, { origin: true })
  await connectDb()

  registerAnthropicProvider()
  registerOpenAIProvider()

  app.get('/api/health', async () => ({ status: 'ok' }))

  registerProjectRoutes({ app })
  registerThreadRoutes({ app })
  registerMessageRoutes({ app })
  registerContextRoutes({ app })
  registerProviderRoutes({ app })
  registerSystemPromptRoutes({ app })
  registerEventRoutes({ app })
  registerServerRoutes({ app })
  registerTicketRoutes({ app })

  startScreenshotWatcher()

  await app.listen({ port, host: '0.0.0.0' })
  console.log(`Dialocus API running on port ${port}`)
}

async function shutdown() {
  stopAllServerProcesses()
  stopAllTicketProcesses()
  stopScreenshotWatcher()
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
