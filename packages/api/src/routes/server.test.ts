import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, existsSync } from 'node:fs'
import { mkdtemp, mkdir, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import Fastify, { type FastifyInstance } from 'fastify'
import { v4 as uuid } from 'uuid'
import { connectDb, closeDb, getDb } from '../db.js'
import { writeSecretsStore } from '../secrets-store.js'
import { SecretsLockedError } from '../secrets-crypto.js'
import type { GlobalConfig } from '@dialocus/shared'
import { EFFORT_LEVELS } from '@dialocus/shared'
import { ticketIdFromFilename, resolveLaunchEnv, resolveTicketRunEnv, parseTicketEffort, parseTicketModel, readTicketListRows, registerServerRoutes } from './server.js'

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
// configured ticket-execution model (T-091) and effort (T-102) reach it through
// DIALOCUS_TICKET_MODEL / DIALOCUS_TICKET_EFFORT in the spawn env.
// resolveTicketRunEnv is the seam the route feeds to spawn(), asserted here
// without launching a run.
test('resolveTicketRunEnv: sets DIALOCUS_TICKET_MODEL from config over the base env', () => {
  const config = { ticketModel: 'claude-sonnet-5', ticketEffort: 'xhigh' } as GlobalConfig
  const env = resolveTicketRunEnv({ config, project: {}, baseEnv: { PATH_SENTINEL: 'from-base' } })

  assert.equal(env.DIALOCUS_TICKET_MODEL, 'claude-sonnet-5') // configured model passed through
  assert.equal(env.PATH_SENTINEL, 'from-base') // base env preserved (no project secrets layered)
})

test('resolveTicketRunEnv: project ticketModel override wins over the global default (T-107)', () => {
  const config = { ticketModel: 'claude-sonnet-5', ticketEffort: 'xhigh' } as GlobalConfig
  const env = resolveTicketRunEnv({ config, project: { ticketModel: 'claude-opus-4-8' }, baseEnv: {} })

  assert.equal(env.DIALOCUS_TICKET_MODEL, 'claude-opus-4-8')
  assert.equal(env.DIALOCUS_TICKET_EFFORT, 'xhigh') // effort still resolved alongside
})

test('resolveTicketRunEnv: falls back to config.ticketModel when the project has none (T-107)', () => {
  const config = { ticketModel: 'claude-sonnet-5', ticketEffort: 'medium' } as GlobalConfig

  // Absent and stored-null (the PUT route $sets null to clear) behave identically.
  const absent = resolveTicketRunEnv({ config, project: {}, baseEnv: {} })
  assert.equal(absent.DIALOCUS_TICKET_MODEL, 'claude-sonnet-5')

  const nulled = resolveTicketRunEnv({ config, project: { ticketModel: null }, baseEnv: {} })
  assert.equal(nulled.DIALOCUS_TICKET_MODEL, 'claude-sonnet-5')
})

test('resolveTicketRunEnv: project ticketEffort override wins over the global default (T-102)', () => {
  const config = { ticketModel: 'claude-sonnet-5', ticketEffort: 'xhigh' } as GlobalConfig
  const env = resolveTicketRunEnv({ config, project: { ticketEffort: 'low' }, baseEnv: {} })

  assert.equal(env.DIALOCUS_TICKET_EFFORT, 'low')
  assert.equal(env.DIALOCUS_TICKET_MODEL, 'claude-sonnet-5') // model still set alongside
})

test('resolveTicketRunEnv: falls back to config.ticketEffort when the project has none (T-102)', () => {
  const config = { ticketModel: 'claude-sonnet-5', ticketEffort: 'medium' } as GlobalConfig

  // Absent and stored-null (the PUT route $sets null to clear) behave identically.
  const absent = resolveTicketRunEnv({ config, project: {}, baseEnv: {} })
  assert.equal(absent.DIALOCUS_TICKET_EFFORT, 'medium')

  const nulled = resolveTicketRunEnv({ config, project: { ticketEffort: null }, baseEnv: {} })
  assert.equal(nulled.DIALOCUS_TICKET_EFFORT, 'medium')
})

// parseTicketEffort mirrors the marker grep in scripts/run-tickets.sh
// ticket_effort() — only an exact `Effort: <level>` line at column 0 counts.
test('parseTicketEffort: each valid level parses (T-102)', () => {
  for (const level of EFFORT_LEVELS) {
    assert.equal(parseTicketEffort({ content: `# T-999: x\nEffort: ${level}\n\n## Goal\n` }), level)
  }
})

test('parseTicketEffort: no marker or an invalid level returns null (T-102)', () => {
  assert.equal(parseTicketEffort({ content: '# T-999: x\n\n## Goal\nstuff\n' }), null)
  assert.equal(parseTicketEffort({ content: '# T-999: x\nEffort: hgih\n' }), null) // typo'd level
})

test('parseTicketEffort: a marker line mid-file is found (T-102)', () => {
  assert.equal(parseTicketEffort({ content: '# T-999: x\n\n## Goal\nstuff\nEffort: max\nmore\n' }), 'max')
})

test('parseTicketEffort: headings and indented/inline-coded examples do NOT match (T-102)', () => {
  assert.equal(parseTicketEffort({ content: '## Effort\nlow\n' }), null)
  assert.equal(parseTicketEffort({ content: '    Effort: low\n' }), null) // indented example
  assert.equal(parseTicketEffort({ content: 'use `Effort: low` to pin it\n' }), null) // inline code
  assert.equal(parseTicketEffort({ content: 'Effort: low and more trailing text\n' }), null) // not the whole line
})

// parseTicketModel mirrors the marker grep in scripts/run-tickets.sh
// ticket_model() — only an exact `Model: <single-token>` line at column 0 counts.
// Any whitespace-free token is a model id; there is no enum to validate against.
test('parseTicketModel: a single-token marker parses, at the top or mid-file (T-107)', () => {
  assert.equal(parseTicketModel({ content: '# T-999: x\nModel: claude-sonnet-5\n\n## Goal\n' }), 'claude-sonnet-5')
  assert.equal(parseTicketModel({ content: '# T-999: x\n\n## Goal\nstuff\nModel: opus\nmore\n' }), 'opus')
})

test('parseTicketModel: no marker returns null (T-107)', () => {
  assert.equal(parseTicketModel({ content: '# T-999: x\n\n## Goal\nstuff\n' }), null)
})

test('parseTicketModel: headings, indented/inline examples and spaced values do NOT match (T-107)', () => {
  assert.equal(parseTicketModel({ content: '## Model\nopus\n' }), null) // heading
  assert.equal(parseTicketModel({ content: '    Model: opus\n' }), null) // indented example
  assert.equal(parseTicketModel({ content: 'use `Model: opus` to pin it\n' }), null) // inline code
  assert.equal(parseTicketModel({ content: 'Model: claude sonnet 5\n' }), null) // value has spaces
})

// The runner reads DIALOCUS_TICKET_MODEL into TICKET_MODEL (falling back to the
// prior hardcoded model for a direct invocation), resolves the per-ticket marker
// over it into CURRENT_TICKET_MODEL, and uses that at every `claude` call. A
// grep-style check is enough given it's bash — no bats harness (T-091/T-107).
test('run-tickets.sh wires DIALOCUS_TICKET_MODEL into every claude call', () => {
  // This file: packages/api/src/routes/server.test.ts → repo root is 4 levels up.
  const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..')
  const script = readFileSync(join(root, 'scripts', 'run-tickets.sh'), 'utf-8')

  assert.match(script, /TICKET_MODEL="\$\{DIALOCUS_TICKET_MODEL:-claude-opus-4-8\}"/)
  assert.match(script, /^ticket_model\(\) \{/m) // the per-ticket marker resolver (T-107)
  // Every `claude` call runs on the resolved model — none left hardcoded.
  const claudeModelFlags = script.match(/claude --model \S+/g) ?? []
  assert.equal(claudeModelFlags.length, 4)
  assert.ok(claudeModelFlags.every((line) => line.includes('--model "$CURRENT_TICKET_MODEL"')))
})

// Same wiring contract for effort (T-102): the env default line exists (its
// hardcoded fallback must equal DEFAULT_EFFORT in shared/models.ts), and all four
// spawns (coding, handoff recovery, QA, retry coding) carry the per-ticket value.
test('run-tickets.sh wires DIALOCUS_TICKET_EFFORT into every claude call (T-102)', () => {
  const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..')
  const script = readFileSync(join(root, 'scripts', 'run-tickets.sh'), 'utf-8')

  assert.match(script, /TICKET_EFFORT="\$\{DIALOCUS_TICKET_EFFORT:-xhigh\}"/)
  const claudeCalls = script.match(/claude --model [^\n]+/g) ?? []
  assert.equal(claudeCalls.length, 4)
  assert.ok(claudeCalls.every((line) => line.includes('--effort "$CURRENT_TICKET_EFFORT"')))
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

// --- readTicketListRows: the shared row reader behind queue + backlog (T-104) ---

test('readTicketListRows: a missing list file is an empty list, not an error', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'ticket-list-'))
  const rows = await readTicketListRows({
    listPath: join(dir, 'backlog.txt'),
    ticketsDir: dir,
    runStatusDir: null,
  })
  assert.deepEqual(rows, [])
})

test('readTicketListRows: skips comments and blanks, badges the Effort:/Model: markers', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'ticket-list-'))
  await writeFile(join(dir, 'queue.txt'), '# header\n\n✅ T-001-done.md\nT-002-pending.md\n')
  await writeFile(join(dir, 'T-002-pending.md'), 'Effort: high\nModel: claude-sonnet-5\n')

  const rows = await readTicketListRows({ listPath: join(dir, 'queue.txt'), ticketsDir: dir, runStatusDir: dir })

  assert.deepEqual(rows.map((r) => r.ticketId), ['T-001', 'T-002'])
  assert.equal(rows[0].completed, true)
  assert.equal(rows[0].pending, false)
  assert.equal(rows[1].completed, false)
  assert.equal(rows[1].pending, true)
  assert.equal(rows[1].effort, 'high')
  assert.equal(rows[1].model, 'claude-sonnet-5')
  // Ticket file absent → both overrides null, not a failed row.
  assert.equal(rows[0].effort, null)
  assert.equal(rows[0].model, null)
})

// A demoted ticket keeps its <id>-status.json in logs/. The backlog is read with
// runStatusDir: null precisely so that stale file can't make a parked ticket
// render as Coding/Done in the UI.
test('readTicketListRows: backlog rows carry no run history even with a stale status file', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'ticket-list-'))
  await writeFile(join(dir, 'backlog.txt'), '✅ T-003-parked.md\n')
  await writeFile(join(dir, 'T-003-status.json'), JSON.stringify({ phase: 'coding', iteration: 2 }))

  const rows = await readTicketListRows({ listPath: join(dir, 'backlog.txt'), ticketsDir: dir, runStatusDir: null })

  assert.equal(rows[0].runStatus, null)
  assert.equal(rows[0].completed, false)

  // Same line read as a queue row does surface the run status.
  const asQueue = await readTicketListRows({ listPath: join(dir, 'backlog.txt'), ticketsDir: dir, runStatusDir: dir })
  assert.deepEqual(asQueue[0].runStatus, { phase: 'coding', iteration: 2 })
  assert.equal(asQueue[0].completed, true)
})

// Run Next must not light up for a queue whose only unfinished line is ❌:
// next_ticket() skips it, so the runner would immediately report an empty queue.
test('readTicketListRows: a ❌ row is neither completed nor pending', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'ticket-list-'))
  await writeFile(join(dir, 'queue.txt'), '❌ T-004-failed.md\n')

  const [row] = await readTicketListRows({ listPath: join(dir, 'queue.txt'), ticketsDir: dir, runStatusDir: dir })

  assert.equal(row.completed, false)
  assert.equal(row.pending, false)
})

// --- DELETE /api/projects/:id/tickets/:filename (T-108) ---
//
// Real Fastify + real Mongo (projects.test.ts pattern), real files on disk. The
// project directory is reached exactly the way production reaches it —
// DIALOCUS_PROJECTS_ROOT joined to the record's slug — so the handler's own
// resolveProjectDir is under test. No runner is spawned: `logs/.running` is the
// whole contract, so the test writes it by hand.
// Each test gets a fresh project id, so fixture records simply accumulate in the
// throwaway `dialocus_test_server` DB. Sweeping them needs a live connection, and
// neither hook can have one: root `before` hooks are not ordered after the
// connectDb one above, and the first-registered `after` already called closeDb().
const FIXTURE_SLUG = 'ticket-delete-fixture'

let ticketApp: FastifyInstance
before(async () => {
  ticketApp = Fastify()
  registerServerRoutes({ app: ticketApp })
  await ticketApp.ready()
})
after(async () => {
  await ticketApp.close()
})

const QUEUE_WITH_HISTORY = '# tickets\n✅ T-001-done.md\nT-002-pending.md\n'
const BACKLOG = 'T-003-parked.md\n'

async function makeTicketProject({ running }: { running: boolean }): Promise<{
  projectId: string
  ticketsDir: string
  logsDir: string
}> {
  const projectsRoot = await mkdtemp(join(tmpdir(), 'projects-root-'))
  process.env.DIALOCUS_PROJECTS_ROOT = projectsRoot

  const projectSlug = FIXTURE_SLUG
  const projectDir = join(projectsRoot, projectSlug)
  const ticketsDir = join(projectDir, 'docs', 'tickets')
  const logsDir = join(projectDir, 'logs')
  await mkdir(ticketsDir, { recursive: true })
  await mkdir(logsDir, { recursive: true })

  await writeFile(join(ticketsDir, 'queue.txt'), QUEUE_WITH_HISTORY)
  await writeFile(join(ticketsDir, 'backlog.txt'), BACKLOG)
  for (const name of ['T-001-done.md', 'T-002-pending.md', 'T-003-parked.md']) {
    await writeFile(join(ticketsDir, name), `# ${name}\n`)
  }
  if (running) await writeFile(join(logsDir, '.running'), '')

  const projectId = uuid()
  const now = new Date().toISOString()
  await getDb().collection('projects').insertOne({
    id: projectId, name: 'P', slug: projectSlug, createdAt: now, updatedAt: now,
  })
  return { projectId, ticketsDir, logsDir }
}

function deleteTicket({ projectId, filename }: { projectId: string; filename: string }) {
  return ticketApp.inject({ method: 'DELETE', url: `/api/projects/${projectId}/tickets/${filename}` })
}

const exists = (path: string): boolean => existsSync(path)
const read = (path: string): string => readFileSync(path, 'utf-8')

// The runner rewrites queue.txt itself (mark_complete/mark_failed) and is executing
// one of these very files. A delete mid-run must not touch anything at all.
test('DELETE ticket: 409 while a run holds the lockfile, and nothing is touched', async () => {
  const { projectId, ticketsDir } = await makeTicketProject({ running: true })

  const res = await deleteTicket({ projectId, filename: 'T-002-pending.md' })

  assert.equal(res.statusCode, 409)
  assert.equal(res.json().error, 'Ticket run in progress')
  assert.equal(exists(join(ticketsDir, 'T-002-pending.md')), true, 'ticket file must survive')
  assert.equal(read(join(ticketsDir, 'queue.txt')), QUEUE_WITH_HISTORY, 'queue.txt byte-identical')
  assert.equal(read(join(ticketsDir, 'backlog.txt')), BACKLOG, 'backlog.txt byte-identical')
})

test('DELETE ticket: unlocked pending queue ticket → file unlinked, queue line dropped', async () => {
  const { projectId, ticketsDir } = await makeTicketProject({ running: false })

  const res = await deleteTicket({ projectId, filename: 'T-002-pending.md' })

  assert.equal(res.statusCode, 200)
  assert.equal(exists(join(ticketsDir, 'T-002-pending.md')), false)
  assert.equal(read(join(ticketsDir, 'queue.txt')), '# tickets\n✅ T-001-done.md\n')
  assert.equal(read(join(ticketsDir, 'backlog.txt')), BACKLOG, 'the other list is untouched')
})

test('DELETE ticket: unlocked backlog ticket → file unlinked, backlog line dropped', async () => {
  const { projectId, ticketsDir } = await makeTicketProject({ running: false })

  const res = await deleteTicket({ projectId, filename: 'T-003-parked.md' })

  assert.equal(res.statusCode, 200)
  assert.equal(exists(join(ticketsDir, 'T-003-parked.md')), false)
  assert.equal(read(join(ticketsDir, 'backlog.txt')), '')
  assert.equal(read(join(ticketsDir, 'queue.txt')), QUEUE_WITH_HISTORY, 'the other list is untouched')
})

// Reachable only from the editor modal (rows offer no delete on ✅/❌ history),
// and it still erases the run-history line along with the file — removeTicket's
// deliberate semantics: "the file is gone, so its history is meaningless".
test('DELETE ticket: unlocked ✅-marked ticket → file and its history line both gone', async () => {
  const { projectId, ticketsDir } = await makeTicketProject({ running: false })

  const res = await deleteTicket({ projectId, filename: 'T-001-done.md' })

  assert.equal(res.statusCode, 200)
  assert.equal(exists(join(ticketsDir, 'T-001-done.md')), false)
  assert.equal(read(join(ticketsDir, 'queue.txt')), '# tickets\nT-002-pending.md\n')
})
