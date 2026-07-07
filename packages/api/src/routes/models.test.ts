import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import Fastify, { type FastifyInstance } from 'fastify'
import { MODEL_SUGGESTIONS } from '@dialocus/shared'
import { registerModelRoutes } from './models.js'

// The route takes an injectable `probe` seam so we can exercise both the success
// and failure paths without a live `claude` spawn. No DB is touched — the models
// route only spawns the probe and computes a cwd.
let app: FastifyInstance
after(async () => { await app?.close() })

test('GET /api/models returns source: probe with the probed list on success', async () => {
  app = Fastify()
  registerModelRoutes({ app, probe: async () => ['claude-opus-4-8', 'claude-sonnet-5'] })
  await app.ready()

  const res = await app.inject({ method: 'GET', url: '/api/models' })
  assert.equal(res.statusCode, 200)
  assert.deepEqual(res.json(), {
    models: ['claude-opus-4-8', 'claude-sonnet-5'],
    source: 'probe',
  })
  await app.close()
})

test('GET /api/models falls back to MODEL_SUGGESTIONS when the probe throws', async () => {
  app = Fastify()
  registerModelRoutes({ app, probe: async () => { throw new Error('probe unavailable') } })
  await app.ready()

  const res = await app.inject({ method: 'GET', url: '/api/models' })
  assert.equal(res.statusCode, 200) // never errors the UI — worst case is the fallback
  assert.deepEqual(res.json(), {
    models: [...MODEL_SUGGESTIONS],
    source: 'fallback',
  })
})
