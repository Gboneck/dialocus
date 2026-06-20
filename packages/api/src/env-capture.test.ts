import { test } from 'node:test'
import assert from 'node:assert/strict'
import { parseDotEnv } from './dotenv-parse.js'
import { flattenEnvFiles, mergeCapturedIntoShared, discoverUntrackedEnvFiles } from './env-capture.js'
import type { ParsedEnvFile } from './env-capture.js'
import type { SecretsStore } from './secrets-store.js'
import type { RunArgs, RunResult, RunFn } from './provisioning/cli.js'

// --- parseDotEnv (the shared helper extracted from routes/secrets.ts) ---

test('parseDotEnv splits on the first =, keeping = in values', () => {
  assert.deepEqual(parseDotEnv('URL=postgres://a=b@host/db'), { URL: 'postgres://a=b@host/db' })
})

test('parseDotEnv skips blank lines and # comments, trims the key but not the value', () => {
  // The line is trimmed first (dropping trailing space), then the key is trimmed;
  // the value keeps whatever sits after the first `=` on the trimmed line.
  const content = ['# a comment', '', '  FOO = bar ', 'BAZ=qux', '   ', '# trailing'].join('\n')
  assert.deepEqual(parseDotEnv(content), { FOO: ' bar', BAZ: 'qux' })
})

test('parseDotEnv ignores lines with no =', () => {
  assert.deepEqual(parseDotEnv('NOPE\nKEY=val'), { KEY: 'val' })
})

// --- flattenEnvFiles (dedup rules) ---

const file = (path: string, values: Record<string, string>): ParsedEnvFile => ({ path, values })

test('single-file keys pass straight through with no collisions', () => {
  const { merged, collisions } = flattenEnvFiles({ files: [file('.env', { A: '1', B: '2' })] })
  assert.deepEqual(merged, { A: '1', B: '2' })
  assert.deepEqual(collisions, [])
})

test('same key, identical value across files is not a conflict', () => {
  const { merged, collisions } = flattenEnvFiles({
    files: [file('.env', { K: 'same' }), file('packages/api/.env', { K: 'same' })],
  })
  assert.deepEqual(merged, { K: 'same' })
  assert.deepEqual(collisions, [])
})

test('conflict: non-localhost value wins over localhost', () => {
  const { merged, collisions } = flattenEnvFiles({
    files: [
      file('.env.development', { API: 'http://localhost:3000' }),
      file('.env.production', { API: 'https://api.example.com' }),
    ],
  })
  assert.equal(merged.API, 'https://api.example.com')
  assert.deepEqual(collisions, [{ key: 'API', keptNonLocalhost: true }])
})

test('conflict: prefers non-localhost regardless of file order (localhost listed last)', () => {
  const { merged } = flattenEnvFiles({
    files: [
      file('.env.production', { DB: 'mongodb://atlas/db' }),
      file('.env.development', { DB: 'mongodb://127.0.0.1/db' }),
    ],
  })
  assert.equal(merged.DB, 'mongodb://atlas/db')
})

test('conflict: all-localhost values keep the first encountered', () => {
  const { merged, collisions } = flattenEnvFiles({
    files: [
      file('.env', { URL: 'http://localhost:3000' }),
      file('packages/api/.env', { URL: 'http://localhost:9999' }),
    ],
  })
  assert.equal(merged.URL, 'http://localhost:3000')
  assert.deepEqual(collisions, [{ key: 'URL', keptNonLocalhost: false }])
})

test('conflict: all-non-localhost values keep the first encountered', () => {
  const { merged, collisions } = flattenEnvFiles({
    files: [file('.env', { K: 'one.example.com' }), file('packages/api/.env', { K: 'two.example.com' })],
  })
  assert.equal(merged.K, 'one.example.com')
  assert.deepEqual(collisions, [{ key: 'K', keptNonLocalhost: false }])
})

// --- mergeCapturedIntoShared (store invariant) ---

function storeWith(partial: Partial<SecretsStore>): SecretsStore {
  return {
    environments: ['local', 'prod'],
    shared: {},
    byEnvironment: { local: {}, prod: {} },
    meta: {},
    ...partial,
  }
}

test('a captured key already shared is overwritten with the captured value', () => {
  const store = storeWith({ shared: { TOKEN: 'old' } })
  const { next, written, skippedPerEnv } = mergeCapturedIntoShared({ store, captured: { TOKEN: 'new' } })
  assert.equal(next.shared.TOKEN, 'new')
  assert.deepEqual(written, ['TOKEN'])
  assert.deepEqual(skippedPerEnv, [])
})

test('a captured key already tracked per-environment is skipped, not duplicated into shared', () => {
  const store = storeWith({ byEnvironment: { local: { MONGO_URI: 'a' }, prod: { MONGO_URI: 'b' } } })
  const { next, written, skippedPerEnv } = mergeCapturedIntoShared({ store, captured: { MONGO_URI: 'c' } })
  assert.equal('MONGO_URI' in next.shared, false)
  assert.deepEqual(written, [])
  assert.deepEqual(skippedPerEnv, ['MONGO_URI'])
})

test('a brand-new captured key lands in shared', () => {
  const store = storeWith({})
  const { next, written } = mergeCapturedIntoShared({ store, captured: { NEW: 'v' } })
  assert.equal(next.shared.NEW, 'v')
  assert.deepEqual(written, ['NEW'])
})

// --- discoverUntrackedEnvFiles (git as source of truth) ---

// A fake `run` returning canned git output keyed by whether the `--ignored` flag is
// present, plus a log of the git invocations for assertions.
function fakeGit(handler: (args: RunArgs) => RunResult): { run: RunFn; calls: RunArgs[] } {
  const calls: RunArgs[] = []
  const run: RunFn = async (args) => {
    calls.push(args)
    return handler(args)
  }
  return { run, calls }
}

test('discoverUntrackedEnvFiles unions ignored + other untracked, drops node_modules and .env.example', async () => {
  const { run } = fakeGit((args) => {
    const ignored = args.args.includes('--ignored')
    const stdout = ignored
      ? ['.env', 'packages/api/.env', 'node_modules/pkg/.env'].join('\0') + '\0'
      : ['packages/app/.env.local', '.env.example'].join('\0') + '\0'
    return { code: 0, stdout, stderr: '' }
  })
  const found = await discoverUntrackedEnvFiles({ dir: '/proj', run })
  assert.deepEqual(found, [
    '/proj/.env',
    '/proj/packages/api/.env',
    '/proj/packages/app/.env.local',
  ])
})

test('discoverUntrackedEnvFiles returns sorted, deterministic order', async () => {
  const { run } = fakeGit((args) => {
    const ignored = args.args.includes('--ignored')
    return {
      code: 0,
      stdout: ignored ? 'packages/api/.env\0.env\0' : '',
      stderr: '',
    }
  })
  const found = await discoverUntrackedEnvFiles({ dir: '/p', run })
  assert.deepEqual(found, ['/p/.env', '/p/packages/api/.env'])
})

test('discoverUntrackedEnvFiles tolerates a failing git listing', async () => {
  const { run } = fakeGit(() => ({ code: 128, stdout: '', stderr: 'not a git repo' }))
  assert.deepEqual(await discoverUntrackedEnvFiles({ dir: '/p', run }), [])
})
