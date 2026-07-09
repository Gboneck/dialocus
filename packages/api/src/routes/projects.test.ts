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

// --- PUT /api/projects/:id ticketModel (T-107) ---
// Free text, unlike effort: any non-empty id is accepted and passed to --model.

test('PUT accepts a ticketModel string and persists it', async () => {
  const id = await insertProject()
  const res = await app.inject({
    method: 'PUT', url: `/api/projects/${id}`,
    payload: { ticketModel: 'claude-sonnet-5' }, headers: { 'content-type': 'application/json' },
  })
  assert.equal(res.statusCode, 200)
  assert.equal(res.json().ticketModel, 'claude-sonnet-5')

  const stored = await getDb().collection('projects').findOne({ id })
  assert.equal(stored?.ticketModel, 'claude-sonnet-5')
})

test('PUT rejects an empty ticketModel and leaves the field unchanged', async () => {
  const id = await insertProject()
  await getDb().collection('projects').updateOne({ id }, { $set: { ticketModel: 'claude-opus-4-8' } })
  const res = await app.inject({
    method: 'PUT', url: `/api/projects/${id}`,
    payload: { ticketModel: '' }, headers: { 'content-type': 'application/json' },
  })
  assert.notEqual(res.statusCode, 200) // zod min(1) — `--model ''` is not a model

  const stored = await getDb().collection('projects').findOne({ id })
  assert.equal(stored?.ticketModel, 'claude-opus-4-8') // unchanged
})

test('PUT null clears the ticketModel override; resolution falls back to the global model', async () => {
  const id = await insertProject()
  await getDb().collection('projects').updateOne({ id }, { $set: { ticketModel: 'claude-haiku-4-5' } })
  const res = await app.inject({
    method: 'PUT', url: `/api/projects/${id}`,
    payload: { ticketModel: null }, headers: { 'content-type': 'application/json' },
  })
  assert.equal(res.statusCode, 200)

  const stored = await getDb().collection('projects').findOne({ id })
  assert.equal(stored?.ticketModel, null)
  const config = { ticketModel: 'claude-sonnet-5', ticketEffort: 'high' } as GlobalConfig
  const env = resolveTicketRunEnv({ config, project: stored!, baseEnv: {} })
  assert.equal(env.DIALOCUS_TICKET_MODEL, 'claude-sonnet-5')
})
