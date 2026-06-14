import { test, before, after, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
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
