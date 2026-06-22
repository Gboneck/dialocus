import { test, before, after, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import { MongoClient } from 'mongodb'
import type { Db } from 'mongodb'
import {
  migrateDatabase,
  assertSafeDestination,
  assertDistinctTargets,
  MIGRATION_COLLECTIONS,
} from './db-migrate.js'

/**
 * The migration core against REAL Mongo (STANDARDS: don't mock the DB) with two
 * distinct databases on localhost playing source + dest. The destination resolver
 * (network/secrets, in the script) is NOT unit-tested here — only the pure copy.
 */

const URI = process.env.MONGODB_URI ?? 'mongodb://localhost:27017'
const SOURCE_DB = 'dialocus_test_migrate_source'
const DEST_DB = 'dialocus_test_migrate_dest'

let client: MongoClient
let source: Db
let dest: Db

before(async () => {
  client = new MongoClient(URI)
  await client.connect()
  source = client.db(SOURCE_DB)
  dest = client.db(DEST_DB)
})

after(async () => {
  await source.dropDatabase()
  await dest.dropDatabase()
  await client.close()
})

beforeEach(async () => {
  await source.dropDatabase()
  await dest.dropDatabase()
})

// Run the real migration with the production collection list.
const migrate = (mode: 'skip' | 'overwrite', dryRun = false) =>
  migrateDatabase({ source, dest, collections: MIGRATION_COLLECTIONS, mode, dryRun })

const reportFor = (reports: Awaited<ReturnType<typeof migrate>>, collection: string) =>
  reports.find((r) => r.collection === collection)!

test('empty dest: every source doc is inserted, counts are correct', async () => {
  await source.collection('projects').insertMany([
    { id: 'p1', slug: 'one' },
    { id: 'p2', slug: 'two' },
  ])
  await source.collection('threads').insertOne({ id: 't1', title: 'hi' })

  const reports = await migrate('skip')

  assert.equal(reportFor(reports, 'projects').sourceCount, 2)
  assert.equal(reportFor(reports, 'projects').inserted, 2)
  assert.equal(reportFor(reports, 'threads').inserted, 1)
  assert.equal(await dest.collection('projects').countDocuments(), 2)
  assert.equal(await dest.collection('threads').countDocuments(), 1)
})

test('idempotency: a second run inserts nothing', async () => {
  await source.collection('projects').insertOne({ id: 'p1', slug: 'one' })
  await migrate('skip')

  const second = await migrate('skip')
  assert.equal(reportFor(second, 'projects').inserted, 0)
  assert.deepEqual(reportFor(second, 'projects').skippedConflicts, ['p1'])
  assert.equal(await dest.collection('projects').countDocuments(), 1)
})

test('source _id is not carried into the dest (dest mints its own)', async () => {
  const inserted = await source.collection('projects').insertOne({ id: 'p1', slug: 'one' })
  await migrate('skip')

  const destDoc = await dest.collection('projects').findOne({ id: 'p1' })
  assert.ok(destDoc)
  assert.notDeepEqual(destDoc!._id, inserted.insertedId)
})

test('conflict + skip (default): existing dest doc unchanged, listed in skippedConflicts', async () => {
  await source.collection('projects').insertOne({ id: 'p1', slug: 'new-value' })
  await dest.collection('projects').insertOne({ id: 'p1', slug: 'existing-value' })

  const reports = await migrate('skip')

  assert.deepEqual(reportFor(reports, 'projects').skippedConflicts, ['p1'])
  assert.equal(reportFor(reports, 'projects').inserted, 0)
  const destDoc = await dest.collection('projects').findOne({ id: 'p1' })
  assert.equal(destDoc!.slug, 'existing-value')
})

test('conflict + overwrite: dest doc fields are replaced from source', async () => {
  await source.collection('projects').insertOne({ id: 'p1', slug: 'new-value' })
  await dest.collection('projects').insertOne({ id: 'p1', slug: 'existing-value' })

  const reports = await migrate('overwrite')

  assert.equal(reportFor(reports, 'projects').overwritten, 1)
  assert.deepEqual(reportFor(reports, 'projects').skippedConflicts, [])
  const destDoc = await dest.collection('projects').findOne({ id: 'p1' })
  assert.equal(destDoc!.slug, 'new-value')
})

test('natural-key matching for global_config (_key singleton)', async () => {
  await source.collection('global_config').insertOne({ _key: 'singleton', atlasProjectId: 'abc' })
  await dest.collection('global_config').insertOne({ _key: 'singleton', atlasProjectId: 'old' })

  // skip leaves it; overwrite replaces it — both must match on `_key`, not `_id`.
  const skipped = await migrate('skip')
  assert.deepEqual(reportFor(skipped, 'global_config').skippedConflicts, ['singleton'])

  await migrate('overwrite')
  const destDoc = await dest.collection('global_config').findOne({ _key: 'singleton' })
  assert.equal(destDoc!.atlasProjectId, 'abc')
  assert.equal(await dest.collection('global_config').countDocuments(), 1)
})

test('natural-key matching for project_secrets (projectId), ciphertext copied verbatim', async () => {
  // Values are opaque ciphertext to the migration — it must copy them byte-for-byte.
  const ciphertext = 'v1:deadbeef:cafef00d'
  await source.collection('project_secrets').insertOne({ projectId: 'proj-1', shared: { K: ciphertext } })

  const reports = await migrate('skip')
  assert.equal(reportFor(reports, 'project_secrets').inserted, 1)
  const destDoc = await dest.collection('project_secrets').findOne({ projectId: 'proj-1' })
  assert.equal(destDoc!.shared.K, ciphertext)
})

test('dryRun: writes nothing but returns the report it would have applied', async () => {
  await source.collection('projects').insertMany([{ id: 'p1' }, { id: 'p2' }])

  const reports = await migrate('skip', true)

  assert.equal(reportFor(reports, 'projects').inserted, 2)
  assert.equal(await dest.collection('projects').countDocuments(), 0)
})

test('assertSafeDestination throws when dest db name differs from source', () => {
  assert.throws(
    () => assertSafeDestination({ destDbName: 'lexome-kids', sourceDbName: 'dialocus_v2' }),
    /lexome-kids/,
  )
  assert.doesNotThrow(() =>
    assertSafeDestination({ destDbName: 'dialocus_v2', sourceDbName: 'dialocus_v2' }),
  )
})

test('assertDistinctTargets throws on identical source/dest, passes when db differs', () => {
  const same = client.db(SOURCE_DB)
  assert.throws(() => assertDistinctTargets({ source, dest: same }), /onto itself/)
  // source and dest here are different databases on the same host — allowed.
  assert.doesNotThrow(() => assertDistinctTargets({ source, dest }))
})
