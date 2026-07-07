import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { mkdir, writeFile, rm } from 'node:fs/promises'
import { connectDb, closeDb, getDb } from '../db.js'
import { writeSecretsStore } from '../secrets-store.js'
import { pushSecretsToGithub, reconcileGithubSecrets } from './secrets.js'

// Real Mongo + real encryption (STANDARDS: don't mock the store). The encrypted
// store needs DIALOCUS_SECRETS_KEY (T-072) and a DB connection; a unique project
// id keeps the run off any real project, cleaned up after.
const PROJECT = 'test-push-github'
before(async () => {
  process.env.DIALOCUS_SECRETS_KEY = 'test-passphrase'
  process.env.MONGODB_DB = 'dialocus_test_secrets'
  await connectDb()
})
after(async () => {
  await getDb().collection('project_secrets').deleteMany({ projectId: PROJECT })
  await closeDb()
})

// A fake gh runner that records each invocation and returns success.
function fakeGh() {
  const calls: { args: string[]; cwd: string; input?: string }[] = []
  const gh = async (opts: { args: string[]; cwd: string; input?: string }) => {
    calls.push(opts)
    return { code: 0, stdout: '', stderr: '' }
  }
  return { gh, calls }
}

test('push uses `gh secret set <key>` with the value via stdin — no --body-file', async () => {
  await writeSecretsStore({
    projectId: PROJECT,
    store: {
      environments: ['local', 'prod'],
      shared: { API_KEY: 'shared-val' },
      byEnvironment: { local: {}, prod: { MONGO_URI: 'prod-uri' } },
      meta: {},
    },
  })

  const { gh, calls } = fakeGh()
  const result = await pushSecretsToGithub({ projectId: PROJECT, dir: '/repo', gh })

  assert.equal(result.ok, true)
  // Every call is the bare `secret set <key>` — the value goes via stdin, never argv.
  for (const call of calls) {
    assert.equal(call.args[0], 'secret')
    assert.equal(call.args[1], 'set')
    assert.equal(call.args.length, 3) // ['secret', 'set', key] — no --body-file
    assert.ok(!call.args.includes('--body-file'))
  }
  // Both prod-resolved keys pushed, each with its resolved value on stdin.
  const byKey = Object.fromEntries(calls.map((c) => [c.args[2], c.input]))
  assert.deepEqual(byKey, { API_KEY: 'shared-val', MONGO_URI: 'prod-uri' })
})

test('a non-zero gh result surfaces { error, pushed } with what got through', async () => {
  await writeSecretsStore({
    projectId: PROJECT,
    store: {
      environments: ['local', 'prod'],
      shared: { FIRST: 'a', SECOND: 'b' },
      byEnvironment: { local: {}, prod: {} },
      meta: {},
    },
  })

  // Succeed on the first key, fail on the second.
  let n = 0
  const gh = async () => (n++ === 0 ? { code: 0, stdout: '', stderr: '' } : { code: 1, stdout: '', stderr: 'boom' })
  const result = await pushSecretsToGithub({ projectId: PROJECT, dir: '/repo', keys: ['FIRST', 'SECOND'], gh })

  assert.equal(result.ok, false)
  if (result.ok) return
  assert.equal(result.error, 'boom')
  assert.deepEqual(result.pushed, ['FIRST'])
})

// ── T-100: GitHub calls run as the project's linked gh login ────────────────

// A fake gh runner that resolves the token for `authedLogin` and records every
// other call (the interesting ones — what env they got).
function fakeGhWithAuth({ authedLogin }: { authedLogin?: string }) {
  const calls: { args: string[]; cwd: string; input?: string; env?: Record<string, string> }[] = []
  const gh = async (opts: { args: string[]; cwd: string; input?: string; env?: Record<string, string> }) => {
    if (opts.args[0] === 'auth') {
      return opts.args[3] === authedLogin
        ? { code: 0, stdout: 'gho_tok\n', stderr: '' }
        : { code: 1, stdout: '', stderr: 'not authed' }
    }
    calls.push(opts)
    if (opts.args[0] === 'secret' && opts.args[1] === 'list') {
      return { code: 0, stdout: JSON.stringify([{ name: 'API_KEY', updatedAt: '2026-07-06T00:00:00Z' }, { name: 'STRAY', updatedAt: '2026-07-06T00:00:00Z' }]), stderr: '' }
    }
    return { code: 0, stdout: '', stderr: '' }
  }
  return { gh, calls }
}

test('push with a linked account: token resolved once, every secret set carries GH_TOKEN', async () => {
  await writeSecretsStore({
    projectId: PROJECT,
    store: { environments: ['local', 'prod'], shared: { API_KEY: 'v' }, byEnvironment: { local: {}, prod: {} }, meta: {} },
  })

  const { gh, calls } = fakeGhWithAuth({ authedLogin: 'work-neal' })
  const result = await pushSecretsToGithub({ projectId: PROJECT, dir: '/repo', githubAccount: 'work-neal', gh })

  assert.equal(result.ok, true)
  assert.ok(calls.length > 0)
  assert.ok(calls.every((c) => c.env?.GH_TOKEN === 'gho_tok'), 'every secret set must carry GH_TOKEN')
  assert.ok(calls.every((c) => !c.args.includes('gho_tok')), 'token must never be in argv')
})

test('push names the missing login and pushes nothing when it is not authed here', async () => {
  const { gh, calls } = fakeGhWithAuth({ authedLogin: undefined })
  const result = await pushSecretsToGithub({ projectId: PROJECT, dir: '/repo', githubAccount: 'gone', gh })

  assert.equal(result.ok, false)
  if (result.ok) return
  assert.equal(result.error, 'gh login gone not authed on this host (not authed)')
  assert.deepEqual(result.pushed, [])
  assert.equal(calls.length, 0, 'no gh call without a token')
})

// reconcile reads the manifest from the project dir — give it a real tmp one so
// the assertion doesn't depend on dialocus's own template.
const RECONCILE_DIR = join(tmpdir(), 'dialocus-test-secrets-reconcile')
before(async () => {
  await mkdir(join(RECONCILE_DIR, '.dialocus'), { recursive: true })
  await writeFile(
    join(RECONCILE_DIR, '.dialocus', 'deploy-manifest.json'),
    JSON.stringify({ secrets: [{ name: 'REQUIRED_KEY', required: true, description: 'd' }], params: [] }),
    'utf-8',
  )
})
after(async () => {
  await rm(RECONCILE_DIR, { recursive: true, force: true })
})

test('reconcile runs gh secret list as the linked account and diffs the names', async () => {
  await writeSecretsStore({
    projectId: PROJECT,
    store: {
      environments: ['local', 'prod'],
      shared: { API_KEY: 'v' },
      byEnvironment: { local: {}, prod: { NOT_PUSHED: 'x' } },
      meta: {},
    },
  })

  const { gh, calls } = fakeGhWithAuth({ authedLogin: 'work-neal' })
  const result = await reconcileGithubSecrets({ projectId: PROJECT, dir: RECONCILE_DIR, githubAccount: 'work-neal', gh })

  assert.equal(result.ok, true)
  if (!result.ok) return
  assert.deepEqual(result.inGitHubNotTracked.map((s) => s.name), ['STRAY'])
  assert.deepEqual(result.trackedNotPushed, ['NOT_PUSHED'])
  assert.deepEqual(result.missingRequired, ['REQUIRED_KEY'])

  const list = calls.find((c) => c.args[0] === 'secret' && c.args[1] === 'list')
  assert.equal(list?.env?.GH_TOKEN, 'gho_tok')
})

test('reconcile without a linked account resolves no token and passes none', async () => {
  const { gh, calls } = fakeGhWithAuth({ authedLogin: undefined })
  const result = await reconcileGithubSecrets({ projectId: PROJECT, dir: RECONCILE_DIR, gh })

  assert.equal(result.ok, true)
  const list = calls.find((c) => c.args[0] === 'secret' && c.args[1] === 'list')
  assert.ok(list, 'the list read still runs')
  assert.equal(list?.env?.GH_TOKEN, undefined, 'active-login behavior unchanged')
})

test('reconcile names the missing login and never calls gh when it is not authed here', async () => {
  const { gh, calls } = fakeGhWithAuth({ authedLogin: undefined })
  const result = await reconcileGithubSecrets({ projectId: PROJECT, dir: RECONCILE_DIR, githubAccount: 'gone', gh })

  assert.deepEqual(result, { ok: false, error: 'gh login gone not authed on this host (not authed)' })
  assert.equal(calls.length, 0, 'no gh call without a token')
})
