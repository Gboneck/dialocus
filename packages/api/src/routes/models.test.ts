import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import Fastify, { type FastifyInstance } from 'fastify'
import { MODEL_SUGGESTIONS } from '@dialocus/shared'
import { registerModelRoutes } from './models.js'

// The route takes an injectable `probe` seam so we can exercise both the success
// and failure paths without a live `claude` spawn, and count how often it ran — the
// cache (T-105) is only observable as "the probe didn't spawn again". No DB is
// touched — the models route only spawns the probe and computes a cwd.
let app: FastifyInstance
after(async () => { await app?.close() })

// Each test gets its own Fastify instance, and so its own cache: the route holds it
// in the registration closure, precisely so one test can't warm another's.
function startRoute(probe: (args: { cwd: string }) => Promise<string[]>): FastifyInstance {
  app = Fastify()
  registerModelRoutes({ app, probe })
  return app
}

test('GET /api/models returns source: probe with the probed list on success', async () => {
  const app = startRoute(async () => ['claude-opus-4-8', 'claude-sonnet-5'])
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
  const app = startRoute(async () => { throw new Error('probe unavailable') })
  await app.ready()

  const res = await app.inject({ method: 'GET', url: '/api/models' })
  assert.equal(res.statusCode, 200) // never errors the UI — worst case is the fallback
  assert.deepEqual(res.json(), {
    models: [...MODEL_SUGGESTIONS],
    source: 'fallback',
  })
  await app.close()
})

test('a successful probe is cached: the second GET serves it without re-probing', async () => {
  let probeCount = 0
  const app = startRoute(async () => { probeCount++; return ['claude-opus-4-8'] })
  await app.ready()

  const first = await app.inject({ method: 'GET', url: '/api/models' })
  const second = await app.inject({ method: 'GET', url: '/api/models' })

  assert.equal(probeCount, 1)
  assert.deepEqual(first.json(), { models: ['claude-opus-4-8'], source: 'probe' })
  assert.deepEqual(second.json(), { models: ['claude-opus-4-8'], source: 'cache' })
  await app.close()
})

test('a failed probe is not cached: the next GET probes again', async () => {
  let probeCount = 0
  const app = startRoute(async () => {
    probeCount++
    if (probeCount === 1) throw new Error('probe unavailable')
    return ['claude-opus-4-8']
  })
  await app.ready()

  const failed = await app.inject({ method: 'GET', url: '/api/models' })
  const recovered = await app.inject({ method: 'GET', url: '/api/models' })

  // A transient failure must not stick until restart — nothing was cached, so the
  // second call re-probes rather than serving the fallback forever.
  assert.equal(probeCount, 2)
  assert.deepEqual(failed.json(), { models: [...MODEL_SUGGESTIONS], source: 'fallback' })
  assert.deepEqual(recovered.json(), { models: ['claude-opus-4-8'], source: 'probe' })
  await app.close()
})

test('?refresh=1 bypasses a warm cache and replaces it with the new list', async () => {
  let probeCount = 0
  const app = startRoute(async () => {
    probeCount++
    return probeCount === 1 ? ['claude-opus-4-8'] : ['claude-opus-4-8', 'claude-opus-4-9']
  })
  await app.ready()

  await app.inject({ method: 'GET', url: '/api/models' }) // warms the cache
  const refreshed = await app.inject({ method: 'GET', url: '/api/models?refresh=1' })
  const afterRefresh = await app.inject({ method: 'GET', url: '/api/models' })

  assert.equal(probeCount, 2)
  assert.deepEqual(refreshed.json(), {
    models: ['claude-opus-4-8', 'claude-opus-4-9'],
    source: 'probe',
  })
  // the refreshed list, not the one it replaced
  assert.deepEqual(afterRefresh.json(), {
    models: ['claude-opus-4-8', 'claude-opus-4-9'],
    source: 'cache',
  })
  await app.close()
})

test('?refresh=1 with a failing probe keeps serving the warm cache', async () => {
  let probeCount = 0
  const app = startRoute(async () => {
    probeCount++
    if (probeCount > 1) throw new Error('probe unavailable')
    return ['claude-opus-4-8']
  })
  await app.ready()

  await app.inject({ method: 'GET', url: '/api/models' }) // warms the cache
  const refreshed = await app.inject({ method: 'GET', url: '/api/models?refresh=1' })

  assert.equal(probeCount, 2)
  // the last known list, never the static fallback — and the cache survives the failure
  assert.deepEqual(refreshed.json(), { models: ['claude-opus-4-8'], source: 'cache' })
  await app.close()
})
