import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { connectDb, closeDb, getDb } from '../db.js'
import { writeSecretsStore } from '../secrets-store.js'
import { pushSecretsToGithub } from './secrets.js'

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
