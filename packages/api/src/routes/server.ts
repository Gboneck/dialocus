import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import { spawn, execSync } from 'child_process'
import type { ChildProcess } from 'child_process'
import { openSync, closeSync, mkdirSync } from 'node:fs'
import { createConnection } from 'node:net'
import { readFile, writeFile, unlink, access, mkdir, readdir } from 'node:fs/promises'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { getDb } from '../db.js'
import { getConfig } from './global-config.js'
import { EffortSchema } from '@dialocus/shared'
import type { GlobalConfig, Effort } from '@dialocus/shared'
import { resolveProjectDir } from '../project-paths.js'
import { readSecretsStore, resolveEnvironment } from '../secrets-store.js'
import type { SecretsStore } from '../secrets-store.js'
import { SecretsLockedError } from '../secrets-crypto.js'
import {
  appendTicket,
  isPlainTicketLine,
  nextTicketNumber,
  numberTicketFilename,
  removeMovableTicket,
  removeTicket,
  renameTicket,
  setTicketHeading,
  stripTicketNumber,
  ticketFilenameOnLine,
  ticketTitleFromContent,
} from './ticket-lists.js'

// Walk up from this file to find the dialocus repo root (contains scripts/run-tickets.sh)
export function dialocusRoot(): string {
  // This file: packages/api/src/routes/server.ts → root is 4 levels up
  return join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..')
}

// Derive a ticket's run-status id from its queue filename: `T-NNN` when the
// name starts with one, else the basename without `.md` (e.g. 01-project-docs.md
// -> 01-project-docs). This is the id the runner uses for <id>-status.json /
// <id>.log, so it MUST stay identical to ticket_id_from_filename() in
// scripts/run-tickets.sh. The caller strips any ✅/❌ marker first.
export function ticketIdFromFilename(filename: string): string {
  const idMatch = filename.match(/^T-\d+/)
  return idMatch ? idMatch[0] : filename.replace(/\.md$/, '')
}

// Track dev server processes so we can clean up on shutdown
const devServerProcesses = new Map<string, ChildProcess>()
const devServerLogPaths = new Map<string, string>()

export function getDevServerLogPath(projectId: string): string | null {
  return devServerLogPaths.get(projectId) ?? null
}

// A project's dev server runs in `local` because that's where T-076 capture lands
// values and where a dev process expects to talk to its local DB/services.
const LAUNCH_ENV = 'local'

// The environment a project's dev server is spawned with: the API's own process env
// with the project's resolved `local` secrets (shared + per-env `local`) layered on
// top, so project secrets win on key collisions while PATH/HOME/etc still pass
// through. No `.env` file is written — this is the whole "DB gets read, env vars get
// passed in" model that makes T-076-captured values usable on any host. Vite exposes
// any injected `VITE_*` keys to the frontend because they're present in the dev
// process's `process.env`.
//
// Secrets locked on this host (no key) must NOT block launch: `readSecretsStore`
// throws `SecretsLockedError`, which we catch and fall back to the plain process env.
// An empty/absent store resolves to `{}`, which naturally degrades to the same.
// `readStore` is injectable only so the locked path is unit-testable on a host that
// has a real key (mirrors `gh = runGh` in routes/secrets.ts).
export async function resolveLaunchEnv({
  projectId,
  readStore = readSecretsStore,
}: {
  projectId: string
  readStore?: (args: { projectId: string }) => Promise<SecretsStore>
}): Promise<NodeJS.ProcessEnv> {
  try {
    const store = await readStore({ projectId })
    const resolved = resolveEnvironment({ store, env: LAUNCH_ENV })
    // Names/counts only — never log secret values.
    console.log(`INFO: dev-server ${projectId} injected ${Object.keys(resolved).length} project secrets`)
    return { ...process.env, ...resolved }
  } catch (err) {
    if (err instanceof SecretsLockedError) {
      console.log(`INFO: dev-server ${projectId} secrets locked; launched with process env only`)
      return { ...process.env }
    }
    throw err
  }
}

// The environment the ticket runner (`scripts/run-tickets.sh`) is spawned with:
// the API's own process env plus two variables — `DIALOCUS_TICKET_MODEL` (T-091)
// and `DIALOCUS_TICKET_EFFORT` (T-102). Both now carry the project's override
// collapsed over the global default (model: T-107); a per-ticket `Effort:` /
// `Model:` marker is resolved by the script itself, per ticket (see
// parseTicketEffort / parseTicketModel below). Unlike the dev server above,
// project secrets are deliberately NOT layered in — the coding/QA agents get a
// bigger blast radius from runtime secrets, so the runner stays on the API's env.
// The runner is a distributed bash script that can't import GlobalConfig, so both
// values have to reach it through the process env rather than a config read.
// `project` is typed structurally so the route's raw Mongo doc passes without
// casting the document (the Record intersection defeats TS's weak-type check,
// like resolveProjectDir).
export function resolveTicketRunEnv({
  config,
  project,
  baseEnv = process.env,
}: {
  config: GlobalConfig
  project: { ticketEffort?: Effort | null; ticketModel?: string | null } & Record<string, unknown>
  baseEnv?: NodeJS.ProcessEnv
}): NodeJS.ProcessEnv {
  return {
    ...baseEnv,
    DIALOCUS_TICKET_MODEL: project.ticketModel ?? config.ticketModel,
    DIALOCUS_TICKET_EFFORT: project.ticketEffort ?? config.ticketEffort,
  }
}

// The per-ticket override markers a ticket file can carry: an `Effort: <level>`
// line (T-102) and a `Model: <id>` line (T-107), each a whole line at column 0 —
// which is what lets a ticket file discuss its own markers inline-coded or
// indented without setting them.
//
// MIRROR CONTRACT (three parties since T-109): these patterns, the marker greps
// in ticket_effort()/ticket_model() in scripts/run-tickets.sh, and setTicketMarker
// below must stay in lockstep. The script is the reader that actually decides a
// run's flags; these are the reader the UI badges from and the writer the row
// controls save through. A pattern that drifts silently means the UI shows a
// marker the runner ignores, or writes one it can't see.
//
// Model ids can't be enumerated like effort levels, so any whitespace-free token
// is accepted — a well-formed but nonexistent id fails at spawn, exactly as it
// would if typed into the global setting.
const MARKER_PATTERNS = {
  Effort: /^Effort: (low|medium|high|xhigh|max)$/,
  Model: /^Model: (\S+)$/,
} as const

export type TicketMarker = keyof typeof MARKER_PATTERNS

// The value on the first line matching the marker's pattern, else null.
function parseTicketMarker({ content, marker }: { content: string; marker: TicketMarker }): string | null {
  for (const line of content.split('\n')) {
    const match = line.match(MARKER_PATTERNS[marker])
    if (match) return match[1]
  }
  return null
}

export function parseTicketEffort({ content }: { content: string }): Effort | null {
  // Safe cast: the Effort pattern enumerates exactly the EffortSchema levels.
  return parseTicketMarker({ content, marker: 'Effort' }) as Effort | null
}

export function parseTicketModel({ content }: { content: string }): string | null {
  return parseTicketMarker({ content, marker: 'Model' })
}

// Rewrite a ticket file's `Effort:` / `Model:` marker line, returning the new
// content (T-109). This is how the row controls on the Tickets tab set a per-ticket
// override — the ticket file stays the single source of truth, so the runner, the
// resolution chain, and the env handoff are all unchanged.
//
// A non-null `value` puts the marker directly under the title (the first `# ` line;
// at the top when the file has none). A null `value` just removes it. The other
// marker's line is never touched, and re-setting the same value is idempotent.
export function setTicketMarker({
  content,
  marker,
  value,
}: {
  content: string
  marker: TicketMarker
  value: string | null
}): string {
  const lines = content.split('\n')

  const existingIndex = lines.findIndex((line) => MARKER_PATTERNS[marker].test(line))
  if (existingIndex !== -1) lines.splice(existingIndex, 1)
  if (value === null) return lines.join('\n')

  // findIndex returns -1 with no title, which places the marker at line 0.
  const titleIndex = lines.findIndex((line) => line.startsWith('# '))
  lines.splice(titleIndex + 1, 0, `${marker}: ${value}`)
  return lines.join('\n')
}

// `to` names the destination list: 'queue' promotes a parked ticket into the
// runner's path, 'backlog' parks a pending one (T-104).
const TicketMoveBody = z.object({
  filename: z.string(),
  to: z.enum(['queue', 'backlog']),
})

// Each *present* key sets its marker (null clears it); an absent key leaves that
// marker alone, so one control can save without knowing the other's value. `model`
// accepts exactly what the marker grammar does — a single whitespace-free token.
const TicketMarkersBody = z.object({
  model: z.string().regex(/^\S+$/).nullable().optional(),
  effort: EffortSchema.nullable().optional(),
})

type TicketRow = {
  filename: string
  // The runner's id for this ticket: what keys <ticketId>-status.json and
  // <ticketId>.log. Always a string, because the runner always needs one.
  ticketId: string
  // The `T-NNN` number, or null when the filename carries none — a backlog
  // ticket (parked, unnumbered by design since T-110) or a legacy unnumbered
  // queue ticket. Distinct from `ticketId`, whose fallback is the filename
  // slug: a slug is a usable log key but not a ticket number, and the table
  // must not display it as one.
  ticketNumber: string | null
  title: string
  completed: boolean
  // A plain, unmarked line: what the runner will execute next, and the only
  // kind of line that can move between the queue and the backlog. Not the same
  // as `!completed` — a ❌ line is neither completed nor pending.
  pending: boolean
  runStatus: { phase: string; iteration: number } | null
  effort: Effort | null
  model: string | null
}

// One row per ticket line of a list file (queue.txt or backlog.txt); a missing
// list file is an empty list, never an error. `runStatusDir` is the logs dir
// holding <ticketId>-status.json, or null for a list the runner never executes
// — no row of such a list can carry run history, so both the ✅ marker and any
// leftover status file from a previous stint in the queue are ignored there.
export async function readTicketListRows({
  listPath,
  ticketsDir,
  runStatusDir,
}: {
  listPath: string
  ticketsDir: string
  runStatusDir: string | null
}): Promise<TicketRow[]> {
  let content: string
  try {
    content = await readFile(listPath, 'utf-8')
  } catch {
    return []
  }

  const lines = content.split('\n').filter((l) => l.trim() !== '' && !l.trim().startsWith('#'))
  return Promise.all(lines.map(async (line) => {
    const completed = runStatusDir !== null && line.trimStart().startsWith('✅')
    const pending = isPlainTicketLine(line)
    const filename = ticketFilenameOnLine(line)
    const ticketId = ticketIdFromFilename(filename)
    const ticketNumber = filename.match(/^T-\d+/)?.[0] ?? null
    const title = titleFromTicketFilename(filename)

    let runStatus: { phase: string; iteration: number } | null = null
    if (runStatusDir) {
      try {
        const statusRaw = await readFile(join(runStatusDir, `${ticketId}-status.json`), 'utf-8')
        const parsed = JSON.parse(statusRaw)
        runStatus = { phase: parsed.phase, iteration: parsed.iteration }
      } catch {
        // no status file yet
      }
    }

    // Per-ticket effort (T-102) and model (T-107) markers, so the UI can badge
    // the row. A missing/unreadable ticket file leaves both null, never a failed row.
    let effort: Effort | null = null
    let model: string | null = null
    try {
      const ticketContent = await readFile(join(ticketsDir, filename), 'utf-8')
      effort = parseTicketEffort({ content: ticketContent })
      model = parseTicketModel({ content: ticketContent })
    } catch {
      // ticket file missing or unreadable
    }

    return { filename, ticketId, ticketNumber, title, completed, pending, runStatus, effort, model }
  }))
}

// The ticket's display title, derived from its filename slug by dropping any
// `T-NNN-` / `NN-` number prefix and the extension. Lossy — the slug has thrown
// away the human title's capitalization and punctuation — so it is only a
// fallback for a ticket file with no H1 to read the real title from.
function titleFromTicketFilename(filename: string): string {
  return filename.replace(/^T-\d+-/, '').replace(/^\d+-/, '').replace(/\.md$/, '').replace(/-/g, ' ')
}

// Every line of a ticket list, or none when the list file doesn't exist. Feeds
// nextTicketNumber, which wants raw lines (✅/❌ markers and all), not rows.
async function readTicketListLines(listPath: string): Promise<string[]> {
  try {
    return (await readFile(listPath, 'utf-8')).split('\n')
  } catch {
    return []
  }
}

// Every ticket filename on disk, so a number stays spent even after its ticket
// is dropped from both lists.
async function readTicketFilenames(ticketsDir: string): Promise<string[]> {
  try {
    return (await readdir(ticketsDir)).filter((name) => name.endsWith('.md'))
  } catch {
    return []
  }
}

// Apply the same line rewrite to both ticket lists — how a rename or delete of
// a ticket reaches whichever list happens to hold it. A missing list file is
// skipped, not created.
async function rewriteTicketLists({
  ticketsDir,
  rewrite,
}: {
  ticketsDir: string
  rewrite: (content: string) => string
}): Promise<void> {
  for (const listName of ['queue.txt', 'backlog.txt']) {
    const listPath = join(ticketsDir, listName)
    try {
      const content = await readFile(listPath, 'utf-8')
      await writeFile(listPath, rewrite(content), 'utf-8')
    } catch { /* list file doesn't exist */ }
  }
}

export function registerServerRoutes({ app }: { app: FastifyInstance }): void {
  // Start dev server (npm start) in the project's directory
  app.post('/api/projects/:id/server/start', async (req, reply) => {
    const { id } = req.params as { id: string }
    const project = await getDb().collection('projects').findOne({ id })
    if (!project) return reply.code(404).send({ error: 'Project not found' })

    const dir = await resolveProjectDir({ project })

    // Kill existing process for this project if any
    const existing = devServerProcesses.get(id)
    if (existing && !existing.killed) {
      existing.kill('SIGTERM')
      devServerProcesses.delete(id)
    }

    // Kill any stale processes on both ports before starting
    const fePort = project.fePort as number | undefined
    const bePort = project.bePort as number | undefined
    for (const p of [fePort, bePort]) {
      if (p) {
        try {
          execSync(`lsof -ti :${p} | xargs kill 2>/dev/null`, { timeout: 5000 })
        } catch {
          // No process on port, or already killed — that's fine
        }
      }
    }

    const logsDir = join(dir, 'logs')
    mkdirSync(logsDir, { recursive: true })
    const logPath = join(logsDir, 'dev-server.log')
    const fd = openSync(logPath, 'w')

    const child = spawn('npm', ['run', 'dev'], {
      cwd: dir,
      stdio: ['ignore', fd, fd],
      detached: true,
      env: await resolveLaunchEnv({ projectId: id }),
    })

    // Parent closes its copy of the fd; child holds it open
    closeSync(fd)

    devServerProcesses.set(id, child)
    devServerLogPaths.set(id, logPath)

    child.on('close', () => {
      devServerProcesses.delete(id)
      devServerLogPaths.delete(id)
    })

    child.on('error', () => {
      devServerProcesses.delete(id)
      devServerLogPaths.delete(id)
    })

    // Unref so the parent process isn't kept alive by the child
    child.unref()

    return { ok: true, pid: child.pid }
  })

  // Stop dev server by killing processes on the configured port
  app.post('/api/projects/:id/server/stop', async (req, reply) => {
    const { id } = req.params as { id: string }
    const project = await getDb().collection('projects').findOne({ id })
    if (!project) return reply.code(404).send({ error: 'Project not found' })

    const fePort = project.fePort as number | undefined
    const bePort = project.bePort as number | undefined
    if (!fePort && !bePort) return reply.code(400).send({ error: 'No ports configured for this project' })

    // Kill tracked process if exists
    const tracked = devServerProcesses.get(id)
    if (tracked && !tracked.killed) {
      tracked.kill('SIGTERM')
      devServerProcesses.delete(id)
    }

    // Also kill anything on both ports using lsof
    for (const p of [fePort, bePort]) {
      if (p) {
        try {
          execSync(`lsof -ti :${p} | xargs kill 2>/dev/null`, { timeout: 5000 })
        } catch {
          // No process on port, or already killed — that's fine
        }
      }
    }

    return { ok: true }
  })

  // Check if the configured port is in use
  app.get('/api/projects/:id/server/status', async (req, reply) => {
    const { id } = req.params as { id: string }
    const project = await getDb().collection('projects').findOne({ id })
    if (!project) return reply.code(404).send({ error: 'Project not found' })

    const fePort = project.fePort as number | undefined
    const bePort = project.bePort as number | undefined

    const [feRunning, beRunning] = await Promise.all([
      fePort ? checkPort(fePort) : Promise.resolve(false),
      bePort ? checkPort(bePort) : Promise.resolve(false),
    ])

    return {
      fe: { running: feRunning, port: fePort ?? null },
      be: { running: beRunning, port: bePort ?? null },
    }
  })

  // Read dev server log
  app.get('/api/projects/:id/server/logs', async (req, reply) => {
    const { id } = req.params as { id: string }
    const project = await getDb().collection('projects').findOne({ id })
    if (!project) return reply.code(404).send({ error: 'Project not found' })

    const dir = await resolveProjectDir({ project })
    const logPath = join(dir, 'logs', 'dev-server.log')

    try {
      const content = await readFile(logPath, 'utf-8')
      return { content }
    } catch {
      return { content: '' }
    }
  })

  // Get ticket queue + backlog (structured). Both lists have the same row
  // shape; only the queue is ever executed by the runner (T-104).
  app.get('/api/projects/:id/tickets/queue', async (req, reply) => {
    const { id } = req.params as { id: string }
    const project = await getDb().collection('projects').findOne({ id })
    if (!project) return reply.code(404).send({ error: 'Project not found' })

    const dir = await resolveProjectDir({ project })
    const ticketsDir = join(dir, 'docs', 'tickets')
    const logsDir = join(dir, 'logs')

    const lockPath = join(logsDir, '.running')
    let isRunning = false
    try {
      await access(lockPath)
      isRunning = true
    } catch { /* no lock */ }

    const [tickets, backlog] = await Promise.all([
      readTicketListRows({ listPath: join(ticketsDir, 'queue.txt'), ticketsDir, runStatusDir: logsDir }),
      // A backlog ticket has never run — a stale status file from before it was
      // demoted must not make it look Coding/Done, so it reads no run status.
      readTicketListRows({ listPath: join(ticketsDir, 'backlog.txt'), ticketsDir, runStatusDir: null }),
    ])
    return { tickets, backlog, isRunning }
  })

  // New endpoint: promote a backlog ticket into the queue, or demote a pending
  // queue ticket into the backlog (T-104).
  app.post('/api/projects/:id/tickets/move', async (req, reply) => {
    const { id } = req.params as { id: string }
    const { filename, to } = TicketMoveBody.parse(req.body)
    const project = await getDb().collection('projects').findOne({ id })
    if (!project) return reply.code(404).send({ error: 'Project not found' })

    const dir = await resolveProjectDir({ project })

    // The runner rewrites queue.txt itself (mark_complete/mark_failed), so a
    // move during a run would race it and could clobber a ✅.
    try {
      await access(join(dir, 'logs', '.running'))
      return reply.code(409).send({ error: 'Ticket run in progress' })
    } catch { /* no lock — safe to rewrite the lists */ }

    const ticketsDir = join(dir, 'docs', 'tickets')
    const sourcePath = join(ticketsDir, to === 'queue' ? 'backlog.txt' : 'queue.txt')
    const destPath = join(ticketsDir, to === 'queue' ? 'queue.txt' : 'backlog.txt')

    let sourceContent: string
    try {
      sourceContent = await readFile(sourcePath, 'utf-8')
    } catch {
      return reply.code(404).send({ error: 'Ticket not found in source list' })
    }

    // Only plain lines move; ✅/❌ run history stays in queue.txt forever.
    const { content: strippedSource, removed } = removeMovableTicket({ content: sourceContent, filename })
    if (!removed) return reply.code(404).send({ error: 'Ticket not found in source list' })

    // A ticket number means "scheduled to run" (T-110), so the move renames the
    // file: demoting strips the number, promoting assigns the next free one.
    // Numbers are never reused — `nextTicketNumber` reads every line of both
    // lists (✅/❌ history included) and every ticket filename on disk, so a
    // recycled number can never collide with a past run's logs/<id>.log.
    // `number` is null for a demote — it is both the new filename's prefix and
    // the H1's, so the two can never drift apart.
    const { newFilename, number } = await (async (): Promise<{ newFilename: string; number: number | null }> => {
      if (to === 'backlog') return { newFilename: stripTicketNumber(filename), number: null }
      const [queueLines, backlogLines, filenames] = await Promise.all([
        readTicketListLines(join(ticketsDir, 'queue.txt')),
        readTicketListLines(join(ticketsDir, 'backlog.txt')),
        readTicketFilenames(ticketsDir),
      ])
      const number = nextTicketNumber({ lines: [...queueLines, ...backlogLines], filenames })
      return { newFilename: numberTicketFilename({ filename, number }), number }
    })()

    // Never clobber an existing ticket. A demote whose stripped name is taken,
    // or a promote racing another, stops here with both lists untouched.
    if (newFilename !== filename) {
      try {
        await access(join(ticketsDir, newFilename))
        return reply.code(409).send({ error: `Ticket file ${newFilename} already exists` })
      } catch { /* free — safe to rename onto it */ }
    }

    // Rename the ticket file and rewrite its H1 to match, because the runner
    // embeds the ticket file in the coding agent's prompt: a heading that
    // disagrees with the filename actively misleads the agent. Write the new
    // file before unlinking the old, so a crash between them leaves both (the
    // stale one unreferenced by any list) rather than neither.
    if (newFilename !== filename) {
      try {
        const content = await readFile(join(ticketsDir, filename), 'utf-8')
        const title = ticketTitleFromContent(content) ?? titleFromTicketFilename(filename)
        await writeFile(join(ticketsDir, newFilename), setTicketHeading({ content, number, title }), 'utf-8')
        await unlink(join(ticketsDir, filename))
      } catch { /* no ticket file: rename nothing, still move the line */ }
    }

    // Remove before append. If the second write fails the ticket is listed
    // nowhere (its .md file still exists) — recoverable. The other order could
    // leave it in both lists, which for a demote means the runner still executes
    // a ticket the user just parked.
    await writeFile(sourcePath, strippedSource, 'utf-8')

    let destContent = ''
    try {
      destContent = await readFile(destPath, 'utf-8')
    } catch { /* destination list doesn't exist yet — create it */ }
    await writeFile(destPath, appendTicket({ content: destContent, filename: newFilename }), 'utf-8')

    return { ok: true, filename: newFilename }
  })

  // Get ticket run status (phase + steps)
  app.get('/api/projects/:id/tickets/:ticketId/run-status', async (req, reply) => {
    const { id, ticketId } = req.params as { id: string; ticketId: string }
    const project = await getDb().collection('projects').findOne({ id })
    if (!project) return reply.code(404).send({ error: 'Project not found' })

    const dir = await resolveProjectDir({ project })
    const statusPath = join(dir, 'logs', `${ticketId}-status.json`)

    try {
      const raw = await readFile(statusPath, 'utf-8')
      return JSON.parse(raw)
    } catch {
      return { phase: null, iteration: 0, steps: [] }
    }
  })

  // Get a per-step log file for a ticket run
  app.get('/api/projects/:id/tickets/:ticketId/run-log/:stepId', async (req, reply) => {
    const { id, ticketId, stepId } = req.params as { id: string; ticketId: string; stepId: string }
    const project = await getDb().collection('projects').findOne({ id })
    if (!project) return reply.code(404).send({ error: 'Project not found' })

    const dir = await resolveProjectDir({ project })
    const logPath = join(dir, 'logs', `${ticketId}-${stepId}.log`)

    try {
      const content = await readFile(logPath, 'utf-8')
      return { content }
    } catch {
      return { content: '' }
    }
  })

  // Run tickets
  app.post('/api/projects/:id/tickets/run', async (req, reply) => {
    const { id } = req.params as { id: string }
    const { mode } = req.body as { mode: 'next' | 'all' }
    const project = await getDb().collection('projects').findOne({ id })
    if (!project) return reply.code(404).send({ error: 'Project not found' })

    const dir = await resolveProjectDir({ project })
    const scriptPath = join(dir, 'scripts', 'run-tickets.sh')

    // Copy canonical script from dialocus into the managed project before running,
    // so managed projects always use the latest version without committing the file.
    const canonicalScriptPath = join(dialocusRoot(), 'scripts', 'run-tickets.sh')
    if (canonicalScriptPath !== scriptPath) {
      let canonical: string
      try {
        canonical = await readFile(canonicalScriptPath, 'utf-8')
      } catch {
        return reply.code(500).send({ error: 'Dialocus canonical run-tickets.sh not found' })
      }
      await mkdir(join(dir, 'scripts'), { recursive: true })
      await writeFile(scriptPath, canonical, { mode: 0o755 })
    }

    const lockPath = join(dir, 'logs', '.running')
    try {
      await access(lockPath)
      return reply.code(409).send({ error: 'A run is already in progress' })
    } catch { /* no lock, proceed */ }

    // Create lock before spawning so the first queue refetch sees isRunning: true immediately
    await mkdir(join(dir, 'logs'), { recursive: true })
    await writeFile(lockPath, '')

    const args = mode === 'all' ? ['scripts/run-tickets.sh', '--all'] : ['scripts/run-tickets.sh']
    // The runner is a distributed bash script that can't import GlobalConfig, so the
    // ticket-execution model (T-091/T-107) and effort (T-102) reach it through the
    // env, each collapsed from project over global. Both are fixed at spawn — a
    // project/global change applies from the next run, while a per-ticket marker is
    // read by the script per ticket.
    const config = await getConfig()
    try {
      const child = spawn('bash', args, {
        cwd: dir,
        stdio: 'ignore',
        detached: true,
        env: resolveTicketRunEnv({ config, project }),
      })
      child.unref()
    } catch (err) {
      await unlink(lockPath).catch(() => {})
      throw err
    }

    return { ok: true }
  })

  // Read ticket content
  app.get('/api/projects/:id/tickets/:filename', async (req, reply) => {
    const { id, filename } = req.params as { id: string; filename: string }
    const project = await getDb().collection('projects').findOne({ id })
    if (!project) return reply.code(404).send({ error: 'Project not found' })

    const dir = await resolveProjectDir({ project })
    const ticketPath = join(dir, 'docs', 'tickets', filename)

    try {
      const content = await readFile(ticketPath, 'utf-8')
      return { content }
    } catch {
      return reply.code(404).send({ error: 'Ticket not found' })
    }
  })

  // Save ticket (with optional rename)
  app.put('/api/projects/:id/tickets/:filename', async (req, reply) => {
    const { id, filename } = req.params as { id: string; filename: string }
    const { content, filename: newFilename } = req.body as { content: string; filename: string }
    const project = await getDb().collection('projects').findOne({ id })
    if (!project) return reply.code(404).send({ error: 'Project not found' })

    const dir = await resolveProjectDir({ project })
    const ticketsDir = join(dir, 'docs', 'tickets')
    const isRename = newFilename !== filename

    // Write content to the target file
    const targetPath = join(ticketsDir, isRename ? newFilename : filename)
    await writeFile(targetPath, content, 'utf-8')

    if (isRename) {
      // Delete old file
      const oldPath = join(ticketsDir, filename)
      try { await unlink(oldPath) } catch { /* already gone */ }

      // Re-point whichever list holds the ticket. It lives in exactly one of
      // them, but the editor opens rows from both, so rewrite both.
      await rewriteTicketLists({
        ticketsDir,
        rewrite: (content) => renameTicket({ content, filename, newFilename }),
      })
    }

    return { ok: true }
  })

  // Set or clear a ticket's per-run `Effort:` / `Model:` marker lines (T-109) —
  // what the model chip and effort control on each pending row save through.
  //
  // Deliberately NOT guarded by the run lockfile, unlike move (T-104) and delete
  // (T-108). Those rewrite a *list* file, racing the runner's own mark_complete /
  // mark_failed rewrite. This rewrites ticket *content*, the same class of edit as
  // an editor-modal save, which has always been unguarded: the runner greps a
  // ticket's markers once at run_ticket() start, so a mid-run edit either lands
  // before that read or applies to the next run.
  app.put('/api/projects/:id/tickets/:filename/markers', async (req, reply) => {
    const { id, filename } = req.params as { id: string; filename: string }
    const body = TicketMarkersBody.safeParse(req.body)
    if (!body.success) return reply.code(400).send({ error: 'Invalid marker value', details: body.error.issues })

    const project = await getDb().collection('projects').findOne({ id })
    if (!project) return reply.code(404).send({ error: 'Project not found' })

    const dir = await resolveProjectDir({ project })
    const ticketPath = join(dir, 'docs', 'tickets', filename)

    let content: string
    try {
      content = await readFile(ticketPath, 'utf-8')
    } catch {
      return reply.code(404).send({ error: 'Ticket not found' })
    }

    const { model, effort } = body.data
    if (model !== undefined) content = setTicketMarker({ content, marker: 'Model', value: model })
    if (effort !== undefined) content = setTicketMarker({ content, marker: 'Effort', value: effort })
    await writeFile(ticketPath, content, 'utf-8')

    return { ok: true }
  })

  // Delete ticket
  app.delete('/api/projects/:id/tickets/:filename', async (req, reply) => {
    const { id, filename } = req.params as { id: string; filename: string }
    const project = await getDb().collection('projects').findOne({ id })
    if (!project) return reply.code(404).send({ error: 'Project not found' })

    const dir = await resolveProjectDir({ project })

    // Same race as the move endpoint: the runner rewrites queue.txt itself
    // (mark_complete/mark_failed). A delete mid-run could clobber that rewrite,
    // or unlink the very ticket file the runner is executing.
    try {
      await access(join(dir, 'logs', '.running'))
      return reply.code(409).send({ error: 'Ticket run in progress' })
    } catch { /* no lock — safe to unlink and rewrite the lists */ }

    const ticketsDir = join(dir, 'docs', 'tickets')

    // Delete the ticket file
    const ticketPath = join(ticketsDir, filename)
    try { await unlink(ticketPath) } catch { /* already gone */ }

    await rewriteTicketLists({
      ticketsDir,
      rewrite: (content) => removeTicket({ content, filename }),
    })

    return { ok: true }
  })

  // Force-delete the run lockfile
  app.delete('/api/projects/:id/tickets/run-lock', async (req, reply) => {
    const { id } = req.params as { id: string }
    const project = await getDb().collection('projects').findOne({ id })
    if (!project) return reply.code(404).send({ error: 'Project not found' })

    const dir = await resolveProjectDir({ project })
    const lockPath = join(dir, 'logs', '.running')
    try {
      await unlink(lockPath)
      return { ok: true }
    } catch {
      return reply.code(404).send({ error: 'No lock file found' })
    }
  })

  // Get ticket progress log
  app.get('/api/projects/:id/tickets/:ticketId/progress', async (req, reply) => {
    const { id, ticketId } = req.params as { id: string; ticketId: string }
    const project = await getDb().collection('projects').findOne({ id })
    if (!project) return reply.code(404).send({ error: 'Project not found' })

    const dir = await resolveProjectDir({ project })
    const progressPath = join(dir, 'logs', `${ticketId}-progress.log`)

    try {
      const content = await readFile(progressPath, 'utf-8')
      return { content }
    } catch {
      return { content: '' }
    }
  })
}

function checkPort(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = createConnection({ port, host: '127.0.0.1' })
    socket.setTimeout(500)
    socket.on('connect', () => {
      socket.destroy()
      resolve(true)
    })
    socket.on('timeout', () => {
      socket.destroy()
      resolve(false)
    })
    socket.on('error', () => {
      resolve(false)
    })
  })
}

export function stopAllDevServers(): void {
  for (const [, proc] of devServerProcesses) {
    if (!proc.killed) proc.kill('SIGTERM')
  }
  devServerProcesses.clear()
}
