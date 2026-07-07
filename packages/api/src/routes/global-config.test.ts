import { test, before, after, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import { GlobalConfigSchema, UpdateGlobalConfigSchema, DEFAULT_MODEL, DEFAULT_EFFORT } from '@dialocus/shared'
import { connectDb, closeDb, getDb } from '../db.js'
import { getConfig } from './global-config.js'

// Real Mongo (STANDARDS: don't mock the DB). We insert a singleton config doc
// directly — simulating one persisted before T-059 added `projectsRoot` — and
// assert getConfig() backfills schema defaults instead of returning undefined.
before(async () => {
  process.env.MONGODB_DB = 'dialocus_test_global_config'
  await connectDb()
})
after(async () => {
  await getDb().collection('global_config').deleteMany({})
  await closeDb()
})
beforeEach(async () => {
  await getDb().collection('global_config').deleteMany({})
})

test('getConfig backfills projectsRoot default for a doc missing the field', async () => {
  // A pre-T-059 singleton: no projectsRoot / Atlas fields.
  await getDb().collection('global_config').insertOne({
    _key: 'singleton',
    claudeMdTemplate: 'hi',
    updatedAt: '2026-01-01T00:00:00.000Z',
  })

  const config = await getConfig()

  assert.equal(config.projectsRoot, '~/workspace') // the schema default, not undefined
  assert.equal(config.atlasProjectId, '')
  assert.equal(config.atlasClusterName, '')
  assert.deepEqual(config.tools, [])
  assert.equal(config.claudeMdTemplate, 'hi') // stored value preserved
})

test('getConfig returns all-defaults config when no doc exists', async () => {
  const config = await getConfig()
  assert.equal(config.projectsRoot, '~/workspace')
  assert.equal(config.claudeMdTemplate, '')
  assert.deepEqual(config.tools, [])
})

test('getConfig backfills the four model defaults for a doc missing them (T-090)', async () => {
  // A pre-T-090 singleton: no chat/summarize/proposal/draftTicket model fields.
  await getDb().collection('global_config').insertOne({
    _key: 'singleton',
    claudeMdTemplate: 'hi',
    updatedAt: '2026-01-01T00:00:00.000Z',
  })

  const config = await getConfig()

  assert.equal(config.chatModel, DEFAULT_MODEL)
  assert.equal(config.summarizeModel, DEFAULT_MODEL)
  assert.equal(config.proposalModel, DEFAULT_MODEL)
  assert.equal(config.draftTicketModel, DEFAULT_MODEL)
})

test('GlobalConfigSchema rejects an empty-string model (T-090)', () => {
  const parsed = GlobalConfigSchema.safeParse({
    updatedAt: '2026-01-01T00:00:00.000Z',
    chatModel: '',
  })
  assert.equal(parsed.success, false)
})

test('getConfig backfills the ticketModel default for a doc missing it (T-091)', async () => {
  // A pre-T-091 singleton: no ticketModel field.
  await getDb().collection('global_config').insertOne({
    _key: 'singleton',
    claudeMdTemplate: 'hi',
    updatedAt: '2026-01-01T00:00:00.000Z',
  })

  const config = await getConfig()

  assert.equal(config.ticketModel, DEFAULT_MODEL)
})

test('GlobalConfigSchema rejects an empty-string ticketModel (T-091)', () => {
  const parsed = GlobalConfigSchema.safeParse({
    updatedAt: '2026-01-01T00:00:00.000Z',
    ticketModel: '',
  })
  assert.equal(parsed.success, false)
})

test('getConfig backfills the chatEffort default for a doc missing it (T-101)', async () => {
  // A pre-T-101 singleton: no chatEffort field.
  await getDb().collection('global_config').insertOne({
    _key: 'singleton',
    claudeMdTemplate: 'hi',
    updatedAt: '2026-01-01T00:00:00.000Z',
  })

  const config = await getConfig()

  assert.equal(config.chatEffort, DEFAULT_EFFORT) // 'xhigh' — Claude Code's CLI default
})

test('GlobalConfigSchema rejects an invalid chatEffort (T-101)', () => {
  const parsed = GlobalConfigSchema.safeParse({
    updatedAt: '2026-01-01T00:00:00.000Z',
    chatEffort: 'turbo',
  })
  assert.equal(parsed.success, false)
})

test('getConfig backfills the ticketEffort default for a doc missing it (T-102)', async () => {
  // A pre-T-102 singleton: no ticketEffort field.
  await getDb().collection('global_config').insertOne({
    _key: 'singleton',
    claudeMdTemplate: 'hi',
    updatedAt: '2026-01-01T00:00:00.000Z',
  })

  const config = await getConfig()

  assert.equal(config.ticketEffort, DEFAULT_EFFORT) // 'xhigh' — behavior unchanged until edited
})

test('UpdateGlobalConfigSchema rejects an invalid ticketEffort (T-102)', () => {
  const parsed = UpdateGlobalConfigSchema.safeParse({ ticketEffort: 'turbo' })
  assert.equal(parsed.success, false)
})
