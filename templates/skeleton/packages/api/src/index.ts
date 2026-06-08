import 'dotenv/config'
import Fastify from 'fastify'
import cors from '@fastify/cors'
import { HealthSchema } from '@__PROJECT_NAME__/shared'
import { connectDb, closeDb } from './db.js'

const port = parseInt(process.env.PORT ?? '5174', 10)

const app = Fastify({ logger: true })

async function start() {
  await app.register(cors, { origin: true })

  // Health does not touch the DB, so the server boots even without Atlas.
  app.get('/api/health', async () => HealthSchema.parse({ ok: true }))

  await connectDb()
  await app.listen({ port, host: '0.0.0.0' })
  console.log(`API running on port ${port}`)
}

async function shutdown() {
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
