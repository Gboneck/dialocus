import { test, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import { resolveSelfSecret } from './self-secrets.js'
import type { SecretsStore } from './secrets-store.js'
import { SecretsLockedError } from './secrets-crypto.js'

// Both collaborators are injected, so these tests need no DB and no real secrets key.
// `storeWith` builds a store whose resolved `local` layer holds the given key/value
// (shared scope is enough — resolveEnvironment overlays byEnvironment.local on it).
function storeWith(values: Record<string, string>): SecretsStore {
  return { environments: ['local', 'prod'], shared: values, byEnvironment: { local: {}, prod: {} }, meta: {} }
}

const foundSelf = async () => ({ id: 'self-project-id' })
const noSelf = async () => null

afterEach(() => {
  delete process.env.OPENAI_API_KEY
})

test('returns the store value when the self-project exists and the key is present', async () => {
  const value = await resolveSelfSecret({
    key: 'OPENAI_API_KEY',
    findSelfProject: foundSelf,
    readStore: async () => storeWith({ OPENAI_API_KEY: 'sk-from-store' }),
  })
  assert.equal(value, 'sk-from-store')
})

test('store value wins over process.env when both are set', async () => {
  process.env.OPENAI_API_KEY = 'sk-from-env'
  const value = await resolveSelfSecret({
    key: 'OPENAI_API_KEY',
    findSelfProject: foundSelf,
    readStore: async () => storeWith({ OPENAI_API_KEY: 'sk-from-store' }),
  })
  assert.equal(value, 'sk-from-store')
})

test('falls back to process.env when the self-project is not found', async () => {
  process.env.OPENAI_API_KEY = 'sk-from-env'
  const value = await resolveSelfSecret({
    key: 'OPENAI_API_KEY',
    findSelfProject: noSelf,
    readStore: async () => storeWith({ OPENAI_API_KEY: 'sk-from-store' }),
  })
  assert.equal(value, 'sk-from-env')
})

test('falls back to process.env when readStore throws SecretsLockedError', async () => {
  process.env.OPENAI_API_KEY = 'sk-from-env'
  const value = await resolveSelfSecret({
    key: 'OPENAI_API_KEY',
    findSelfProject: foundSelf,
    readStore: async () => {
      throw new SecretsLockedError()
    },
  })
  assert.equal(value, 'sk-from-env')
})

test('falls back to process.env when the key is absent/empty in the resolved store', async () => {
  process.env.OPENAI_API_KEY = 'sk-from-env'
  // Present-but-empty must not win — an empty string is treated as a miss.
  const value = await resolveSelfSecret({
    key: 'OPENAI_API_KEY',
    findSelfProject: foundSelf,
    readStore: async () => storeWith({ OPENAI_API_KEY: '' }),
  })
  assert.equal(value, 'sk-from-env')
})

test('returns undefined when neither source has the key', async () => {
  const value = await resolveSelfSecret({
    key: 'OPENAI_API_KEY',
    findSelfProject: noSelf,
    readStore: async () => storeWith({}),
  })
  assert.equal(value, undefined)
})

test('a non-locked store error propagates (not swallowed as a miss)', async () => {
  await assert.rejects(
    resolveSelfSecret({
      key: 'OPENAI_API_KEY',
      findSelfProject: foundSelf,
      readStore: async () => {
        throw new Error('mongo exploded')
      },
    }),
    /mongo exploded/,
  )
})
