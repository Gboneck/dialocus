import { test, before, after, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import Fastify, { type FastifyInstance } from 'fastify'
import { v4 as uuid } from 'uuid'
import { ThreadSchema, EFFORT_LEVELS } from '@dialocus/shared'
import { registerThreadRoutes } from './threads.js'
import { connectDb, closeDb, getDb } from '../db.js'

// Real Fastify + real Mongo (STANDARDS: don't mock the DB), mirroring the other
// route tests. Only the thread routes are registered — the PUT /model endpoint is
// what we exercise here.
let app: FastifyInstance
before(async () => {
  process.env.MONGODB_DB = 'dialocus_test_threads'
  await connectDb()
  app = Fastify()
  registerThreadRoutes({ app })
  await app.ready()
})
after(async () => {
  await getDb().collection('threads').deleteMany({})
  await app.close()
  await closeDb()
})
beforeEach(async () => {
  await getDb().collection('threads').deleteMany({})
})

async function insertThread({ model = null }: { model?: string | null } = {}): Promise<string> {
  const id = uuid()
  const now = new Date().toISOString()
  await getDb().collection('threads').insertOne({
    id, projectId: uuid(), mode: 'tech-lead', title: 'T', claudeSessionId: null,
    model, messages: [], createdAt: now, updatedAt: now,
  })
  return id
}

// --- Schema defaults (pure, no DB) ---

test('ThreadSchema backfills model to null for a doc missing the field (T-090)', () => {
  const now = new Date().toISOString()
  const thread = ThreadSchema.parse({
    id: uuid(), projectId: uuid(), mode: 'tech-lead', title: 'T',
    messages: [], createdAt: now, updatedAt: now,
  })
  assert.equal(thread.model, null)
})

test('ThreadSchema rejects an empty-string model (T-090)', () => {
  const now = new Date().toISOString()
  const parsed = ThreadSchema.safeParse({
    id: uuid(), projectId: uuid(), mode: 'tech-lead', title: 'T', model: '',
    messages: [], createdAt: now, updatedAt: now,
  })
  assert.equal(parsed.success, false)
})

// --- PUT /api/threads/:id/model ---

test('PUT /model updates the field and returns the thread', async () => {
  const id = await insertThread()
  const res = await app.inject({
    method: 'PUT', url: `/api/threads/${id}/model`,
    payload: { model: 'sonnet' }, headers: { 'content-type': 'application/json' },
  })
  assert.equal(res.statusCode, 200)
  assert.equal(res.json().model, 'sonnet')

  const stored = await getDb().collection('threads').findOne({ id })
  assert.equal(stored?.model, 'sonnet')
})

test('PUT /model returns 404 for a missing thread', async () => {
  const res = await app.inject({
    method: 'PUT', url: `/api/threads/${uuid()}/model`,
    payload: { model: 'sonnet' }, headers: { 'content-type': 'application/json' },
  })
  assert.equal(res.statusCode, 404)
})

test('PUT /model rejects an empty-string model and leaves the field unchanged', async () => {
  const id = await insertThread({ model: 'opus' })
  const res = await app.inject({
    method: 'PUT', url: `/api/threads/${id}/model`,
    payload: { model: '' }, headers: { 'content-type': 'application/json' },
  })
  assert.notEqual(res.statusCode, 200)

  const stored = await getDb().collection('threads').findOne({ id })
  assert.equal(stored?.model, 'opus') // unchanged
})

// --- PUT /api/threads/:id/effort (T-101) ---

test('ThreadSchema backfills effort to null for a doc missing the field (T-101)', () => {
  const now = new Date().toISOString()
  const thread = ThreadSchema.parse({
    id: uuid(), projectId: uuid(), mode: 'tech-lead', title: 'T',
    messages: [], createdAt: now, updatedAt: now,
  })
  assert.equal(thread.effort, null)
})

test('PUT /effort accepts every valid level and persists it', async () => {
  for (const level of EFFORT_LEVELS) {
    const id = await insertThread()
    const res = await app.inject({
      method: 'PUT', url: `/api/threads/${id}/effort`,
      payload: { effort: level }, headers: { 'content-type': 'application/json' },
    })
    assert.equal(res.statusCode, 200, `expected 200 for effort=${level}`)
    assert.equal(res.json().effort, level)

    const stored = await getDb().collection('threads').findOne({ id })
    assert.equal(stored?.effort, level)
  }
})

test('PUT /effort rejects an invalid value and leaves the field unchanged', async () => {
  const id = await insertThread()
  await getDb().collection('threads').updateOne({ id }, { $set: { effort: 'low' } })
  const res = await app.inject({
    method: 'PUT', url: `/api/threads/${id}/effort`,
    payload: { effort: 'turbo' }, headers: { 'content-type': 'application/json' },
  })
  assert.notEqual(res.statusCode, 200)

  const stored = await getDb().collection('threads').findOne({ id })
  assert.equal(stored?.effort, 'low') // unchanged
})

test('PUT /effort returns 404 for a missing thread', async () => {
  const res = await app.inject({
    method: 'PUT', url: `/api/threads/${uuid()}/effort`,
    payload: { effort: 'high' }, headers: { 'content-type': 'application/json' },
  })
  assert.equal(res.statusCode, 404)
})
