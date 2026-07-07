import { test, before, after, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import Fastify, { type FastifyInstance } from 'fastify'
import { v4 as uuid } from 'uuid'
import { EFFORT_LEVELS } from '@dialocus/shared'
import type { GlobalConfig } from '@dialocus/shared'
import { registerProjectRoutes } from './projects.js'
import { resolveTicketRunEnv } from './server.js'
import { connectDb, closeDb, getDb } from '../db.js'

// Real Fastify + real Mongo (STANDARDS: don't mock the DB), mirroring
// threads.test.ts. Only the project routes are registered — PUT /api/projects/:id
// with the ticketEffort override (T-102) is what we exercise here.
let app: FastifyInstance
before(async () => {
  process.env.MONGODB_DB = 'dialocus_test_projects'
  await connectDb()
  app = Fastify()
  registerProjectRoutes({ app })
  await app.ready()
})
after(async () => {
  await getDb().collection('projects').deleteMany({})
  await app.close()
  await closeDb()
})
beforeEach(async () => {
  await getDb().collection('projects').deleteMany({})
})

async function insertProject(): Promise<string> {
  const id = uuid()
  const now = new Date().toISOString()
  await getDb().collection('projects').insertOne({
    id, name: 'P', slug: `p-${id}`, createdAt: now, updatedAt: now,
  })
  return id
}

// --- PUT /api/projects/:id ticketEffort (T-102) ---

test('PUT accepts every valid ticketEffort level and persists it', async () => {
  const id = await insertProject()
  for (const level of EFFORT_LEVELS) {
    const res = await app.inject({
      method: 'PUT', url: `/api/projects/${id}`,
      payload: { ticketEffort: level }, headers: { 'content-type': 'application/json' },
    })
    assert.equal(res.statusCode, 200, `expected 200 for ticketEffort=${level}`)
    assert.equal(res.json().ticketEffort, level)

    const stored = await getDb().collection('projects').findOne({ id })
    assert.equal(stored?.ticketEffort, level)
  }
})

test('PUT rejects an invalid ticketEffort and leaves the field unchanged', async () => {
  const id = await insertProject()
  await getDb().collection('projects').updateOne({ id }, { $set: { ticketEffort: 'low' } })
  const res = await app.inject({
    method: 'PUT', url: `/api/projects/${id}`,
    payload: { ticketEffort: 'turbo' }, headers: { 'content-type': 'application/json' },
  })
  assert.notEqual(res.statusCode, 200)

  const stored = await getDb().collection('projects').findOne({ id })
  assert.equal(stored?.ticketEffort, 'low') // unchanged
})

test('PUT null clears the override; resolution falls back to the global default', async () => {
  const id = await insertProject()
  await getDb().collection('projects').updateOne({ id }, { $set: { ticketEffort: 'low' } })
  const res = await app.inject({
    method: 'PUT', url: `/api/projects/${id}`,
    payload: { ticketEffort: null }, headers: { 'content-type': 'application/json' },
  })
  assert.equal(res.statusCode, 200)

  // The route $sets null rather than $unset-ing (the account fields' pattern) —
  // resolution must treat that like absent and use the global default.
  const stored = await getDb().collection('projects').findOne({ id })
  assert.equal(stored?.ticketEffort, null)
  const config = { ticketModel: 'claude-sonnet-5', ticketEffort: 'high' } as GlobalConfig
  const env = resolveTicketRunEnv({ config, project: stored!, baseEnv: {} })
  assert.equal(env.DIALOCUS_TICKET_EFFORT, 'high')
})
