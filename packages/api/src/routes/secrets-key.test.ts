import { test, before, after, beforeEach, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import Fastify, { type FastifyInstance } from 'fastify'
import { mkdtempSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { connectDb, closeDb } from '../db.js'
import { registerSecretsRoutes } from './secrets.js'
import { keyFilePath, readKeyFile, writeKeyFile, invalidateKeyFileCache } from '../secrets-key-file.js'
import { secretsKeySource } from '../secrets-crypto.js'

// Real Fastify + real Mongo (the set endpoint runs the local→DB migration). Each
// test gets a throwaway $HOME so `~/.dialocus/secrets-key` is an isolated temp file
// — os.homedir() reads $HOME on POSIX. No key configured at the start of a test.
let app: FastifyInstance
let home: string
const realHome = process.env.HOME

before(async () => {
  process.env.MONGODB_DB = 'dialocus_test_secrets_key'
  delete process.env.DIALOCUS_SECRETS_KEY
  await connectDb()
  app = Fastify()
  registerSecretsRoutes({ app })
  await app.ready()
})

after(async () => {
  await app.close()
  await closeDb()
  if (realHome !== undefined) process.env.HOME = realHome
})

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'dialocus-key-'))
  process.env.HOME = home
  delete process.env.DIALOCUS_SECRETS_KEY
  invalidateKeyFileCache()
})

afterEach(() => {
  rmSync(home, { recursive: true, force: true })
  invalidateKeyFileCache()
})

const setKey = (payload: object) => app.inject({ method: 'POST', url: '/api/secrets/key', payload })

test('writeKeyFile round-trips through readKeyFile and is mode 0600', () => {
  writeKeyFile({ key: 'a-sufficiently-long-key' })
  assert.equal(readKeyFile(), 'a-sufficiently-long-key')
  assert.equal(statSync(keyFilePath()).mode & 0o777, 0o600)
})

test('secretsKeySource: env wins over file, file when only file, null when neither', () => {
  assert.equal(secretsKeySource(), null)
  writeKeyFile({ key: 'file-key-1234567890' })
  assert.equal(secretsKeySource(), 'file')
  process.env.DIALOCUS_SECRETS_KEY = 'env-key'
  assert.equal(secretsKeySource(), 'env')
})

test('key-status: not configured → file after generate', async () => {
  const before = await app.inject({ method: 'GET', url: '/api/secrets/key-status' })
  assert.deepEqual(before.json(), { configured: false, source: null })

  const set = await setKey({ generate: true })
  assert.equal(set.statusCode, 200)
  const body = set.json()
  assert.equal(body.source, 'file')
  assert.ok(body.key.length >= 16)
  assert.equal(readKeyFile(), body.key) // generate persisted the minted key to the file

  const after = await app.inject({ method: 'GET', url: '/api/secrets/key-status' })
  assert.deepEqual(after.json(), { configured: true, source: 'file' })
})

test('setting a key when one is already set → 409 (no rotation, no overwrite)', async () => {
  writeKeyFile({ key: 'preexisting-key-123456' })
  const res = await setKey({ generate: true })
  assert.equal(res.statusCode, 409)
  assert.equal(readKeyFile(), 'preexisting-key-123456') // untouched
})

test('setting a key when DIALOCUS_SECRETS_KEY is set → 409 (env manages it)', async () => {
  process.env.DIALOCUS_SECRETS_KEY = 'env-managed-key'
  const res = await setKey({ generate: true })
  assert.equal(res.statusCode, 409)
  assert.match(res.json().error, /DIALOCUS_SECRETS_KEY/)
  assert.equal(readKeyFile(), null) // no file written
})

test('pasting a too-short key → 400 with a clear message', async () => {
  const res = await setKey({ key: 'short' })
  assert.equal(res.statusCode, 400)
  assert.match(res.json().error, /at least 16/)
  assert.equal(readKeyFile(), null)
})

test('paste a valid key, then reveal returns it', async () => {
  const set = await setKey({ key: 'paste-this-long-key-1234' })
  assert.equal(set.statusCode, 200)
  assert.equal(set.json().key, 'paste-this-long-key-1234')

  const reveal = await app.inject({ method: 'GET', url: '/api/secrets/key' })
  assert.equal(reveal.statusCode, 200)
  assert.deepEqual(reveal.json(), { key: 'paste-this-long-key-1234', source: 'file' })
})

test('reveal when no key is configured → 400', async () => {
  const reveal = await app.inject({ method: 'GET', url: '/api/secrets/key' })
  assert.equal(reveal.statusCode, 400)
})
