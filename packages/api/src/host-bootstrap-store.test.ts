import { test, before, after, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import { connectDb, closeDb, getDb } from './db.js'
import { writeSecretsStore } from './secrets-store.js'
import { verifySelfStoreKey } from './host-bootstrap.js'

/**
 * verifySelfStoreKey against REAL Mongo (STANDARDS: don't mock the DB) with a
 * seeded dialocus project + an encrypted store: the right key reads, a wrong key
 * surfaces the decrypt failure, and a missing self-project leaves the key unproven.
 * The store reader is the REAL `readSecretsStore` (so decryption actually runs); the
 * self-project lookup is the injected seam.
 */

const RIGHT_KEY = 'right-key-correct-horse-battery-staple'
const WRONG_KEY = 'wrong-key-totally-different-passphrase'
const SELF_PROJECT_ID = 'self-project-under-test'

before(async () => {
  process.env.MONGODB_DB = 'dialocus_test_host_bootstrap'
  await connectDb()
})
after(async () => {
  await getDb().collection('project_secrets').deleteMany({})
  await closeDb()
  delete process.env.DIALOCUS_SECRETS_KEY
})
beforeEach(async () => {
  await getDb().collection('project_secrets').deleteMany({})
})

// Seed a non-empty encrypted store for the self project, encrypted with RIGHT_KEY,
// so reading it later actually exercises a decrypt (an empty store would not).
async function seedEncryptedStore(): Promise<void> {
  process.env.DIALOCUS_SECRETS_KEY = RIGHT_KEY
  await writeSecretsStore({
    projectId: SELF_PROJECT_ID,
    store: {
      environments: ['local', 'prod'],
      shared: { OPENAI_API_KEY: 'sk-secret-value' },
      byEnvironment: { local: {}, prod: {} },
      meta: {},
    },
  })
}

test('verifySelfStoreKey: the right key decrypts the seeded store', async () => {
  await seedEncryptedStore()
  process.env.DIALOCUS_SECRETS_KEY = RIGHT_KEY
  const check = await verifySelfStoreKey({ findSelfProject: async () => ({ id: SELF_PROJECT_ID }) })
  assert.equal(check.selfProjectId, SELF_PROJECT_ID)
  assert.equal(check.keyDecrypts, true)
})

test('verifySelfStoreKey: a wrong key surfaces the decrypt failure', async () => {
  await seedEncryptedStore()
  process.env.DIALOCUS_SECRETS_KEY = WRONG_KEY
  const check = await verifySelfStoreKey({ findSelfProject: async () => ({ id: SELF_PROJECT_ID }) })
  assert.equal(check.selfProjectId, SELF_PROJECT_ID)
  assert.equal(check.keyDecrypts, false)
  assert.ok(check.error, 'a decrypt failure carries an error message')
})

test('verifySelfStoreKey: a missing self-project leaves the key unproven', async () => {
  process.env.DIALOCUS_SECRETS_KEY = RIGHT_KEY
  const check = await verifySelfStoreKey({ findSelfProject: async () => null })
  assert.equal(check.selfProjectId, null)
  assert.equal(check.keyDecrypts, false)
})
