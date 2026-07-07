import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { connectDb, closeDb, getDb } from '../db.js'
import { writeSecretsStore } from '../secrets-store.js'
import { SecretsLockedError } from '../secrets-crypto.js'
import type { GlobalConfig } from '@dialocus/shared'
import { ticketIdFromFilename, resolveLaunchEnv, resolveTicketRunEnv } from './server.js'

// The id must match scripts/run-tickets.sh ticket_id_from_filename(): `T-NNN`
// when present, else the basename without `.md`. The caller strips ✅/❌ first.
test('ticketIdFromFilename: T-NNN names keep their ticket id', () => {
  assert.equal(ticketIdFromFilename('T-002-foo.md'), 'T-002')
  assert.equal(ticketIdFromFilename('T-067-run-tickets-any-filename.md'), 'T-067')
})

test('ticketIdFromFilename: non-T names fall back to basename without .md', () => {
  assert.equal(ticketIdFromFilename('01-project-docs.md'), '01-project-docs')
  assert.equal(ticketIdFromFilename('05-launch.md'), '05-launch')
})

// The ticket runner (scripts/run-tickets.sh) can't import GlobalConfig, so the
// configured ticket-execution model reaches it through DIALOCUS_TICKET_MODEL in the
// spawn env (T-091). resolveTicketRunEnv is the seam the route feeds to spawn(),
// asserted here without launching a run.
test('resolveTicketRunEnv: sets DIALOCUS_TICKET_MODEL from config over the base env', () => {
  const config = { ticketModel: 'claude-sonnet-5' } as GlobalConfig
  const env = resolveTicketRunEnv({ config, baseEnv: { PATH_SENTINEL: 'from-base' } })

  assert.equal(env.DIALOCUS_TICKET_MODEL, 'claude-sonnet-5') // configured model passed through
  assert.equal(env.PATH_SENTINEL, 'from-base') // base env preserved (no project secrets layered)
})

// The runner reads DIALOCUS_TICKET_MODEL into TICKET_MODEL (falling back to the
// prior hardcoded model for a direct invocation) and uses it at every `claude`
// call. A grep-style check is enough given it's bash — no bats harness (T-091).
test('run-tickets.sh wires DIALOCUS_TICKET_MODEL into every claude call', () => {
  // This file: packages/api/src/routes/server.test.ts → repo root is 4 levels up.
  const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..')
  const script = readFileSync(join(root, 'scripts', 'run-tickets.sh'), 'utf-8')

  assert.match(script, /TICKET_MODEL="\$\{DIALOCUS_TICKET_MODEL:-claude-opus-4-8\}"/)
  // Every `claude` call runs on the configured model — none left hardcoded.
  const claudeModelFlags = script.match(/claude --model \S+/g) ?? []
  assert.equal(claudeModelFlags.length, 4)
  assert.ok(claudeModelFlags.every((line) => line.includes('--model "$TICKET_MODEL"')))
})

// Real Mongo + real encryption for the store read (STANDARDS: don't mock the store).
// The encrypted store needs DIALOCUS_SECRETS_KEY (T-072) and a DB connection; a
// unique project id keeps the run off any real project, cleaned up after.
const LAUNCH_PROJECT = 'test-launch-env'
before(async () => {
  process.env.DIALOCUS_SECRETS_KEY = 'test-passphrase'
  process.env.MONGODB_DB = 'dialocus_test_server'
  await connectDb()
})
after(async () => {
  await getDb().collection('project_secrets').deleteMany({ projectId: LAUNCH_PROJECT })
  await closeDb()
})

test('resolveLaunchEnv: layers resolved local secrets over process.env, project wins', async () => {
  // `local` resolves to shared overlaid with byEnvironment.local. PATH is set by the
  // process env; DB_URL collides and the project value must win.
  process.env.PATH_SENTINEL = 'from-process'
  process.env.DB_URL = 'process-db'
  await writeSecretsStore({
    projectId: LAUNCH_PROJECT,
    store: {
      environments: ['local', 'prod'],
      shared: { API_KEY: 'shared-key', DB_URL: 'local-db' },
      byEnvironment: { local: { VITE_FLAG: 'on' }, prod: { DB_URL: 'prod-db' } },
      meta: {},
    },
  })

  const env = await resolveLaunchEnv({ projectId: LAUNCH_PROJECT })

  assert.equal(env.PATH_SENTINEL, 'from-process') // non-secret process env passes through
  assert.equal(env.API_KEY, 'shared-key') // shared key injected
  assert.equal(env.VITE_FLAG, 'on') // per-env local value injected (reaches Vite)
  assert.equal(env.DB_URL, 'local-db') // project secret wins over process.env on collision
})

test('resolveLaunchEnv: absent store degrades to plain process.env', async () => {
  process.env.PLAIN_SENTINEL = 'present'
  // A project with no secrets doc → freshStore → resolves to {} → just process.env.
  const env = await resolveLaunchEnv({ projectId: 'test-launch-no-doc' })

  assert.equal(env.PLAIN_SENTINEL, 'present')
})

test('resolveLaunchEnv: locked store falls back to process.env without throwing', async () => {
  process.env.LOCKED_SENTINEL = 'still-here'
  // Inject a reader that throws as a locked host would; launch must not depend on
  // the secrets feature being unlocked.
  const env = await resolveLaunchEnv({
    projectId: LAUNCH_PROJECT,
    readStore: async () => {
      throw new SecretsLockedError()
    },
  })

  assert.equal(env.LOCKED_SENTINEL, 'still-here')
  assert.equal(env.DIALOCUS_SECRETS_KEY, process.env.DIALOCUS_SECRETS_KEY)
})
