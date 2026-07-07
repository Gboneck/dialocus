import type { FastifyInstance } from 'fastify'
import { spawn, execSync } from 'child_process'
import type { ChildProcess } from 'child_process'
import { openSync, closeSync, mkdirSync } from 'node:fs'
import { createConnection } from 'node:net'
import { readFile, writeFile, unlink, access, mkdir } from 'node:fs/promises'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { getDb } from '../db.js'
import { getConfig } from './global-config.js'
import type { GlobalConfig, Effort } from '@dialocus/shared'
import { resolveProjectDir } from '../project-paths.js'
import { readSecretsStore, resolveEnvironment } from '../secrets-store.js'
import type { SecretsStore } from '../secrets-store.js'
import { SecretsLockedError } from '../secrets-crypto.js'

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
// the API's own process env plus two variables — `DIALOCUS_TICKET_MODEL` carrying
// the configured ticket-execution model (T-091), and `DIALOCUS_TICKET_EFFORT`
// carrying the project's effort override collapsed over the global default
// (T-102; a per-ticket `Effort:` marker is resolved by the script itself, see
// parseTicketEffort below). Unlike the dev server above, project secrets are
// deliberately NOT layered in — the coding/QA agents get a bigger blast radius
// from runtime secrets, so the runner stays on the API's env. The runner is a
// distributed bash script that can't import GlobalConfig, so both values have to
// reach it through the process env rather than a config read. `project` is typed
// structurally so the route's raw Mongo doc passes without casting the document
// (the Record intersection defeats TS's weak-type check, like resolveProjectDir).
export function resolveTicketRunEnv({
  config,
  project,
  baseEnv = process.env,
}: {
  config: GlobalConfig
  project: { ticketEffort?: Effort | null } & Record<string, unknown>
  baseEnv?: NodeJS.ProcessEnv
}): NodeJS.ProcessEnv {
  return {
    ...baseEnv,
    DIALOCUS_TICKET_MODEL: config.ticketModel,
    DIALOCUS_TICKET_EFFORT: project.ticketEffort ?? config.ticketEffort,
  }
}

// A ticket file's per-ticket effort override (T-102): the level from the first
// line exactly matching `Effort: <level>` at column 0, else null. The pattern
// MUST stay identical to the marker grep in ticket_effort() in
// scripts/run-tickets.sh (same mirror-contract as ticketIdFromFilename).
export function parseTicketEffort({ content }: { content: string }): Effort | null {
  const match = content.match(/^Effort: (low|medium|high|xhigh|max)$/m)
  return match ? (match[1] as Effort) : null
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

  // Get ticket queue (structured)
  app.get('/api/projects/:id/tickets/queue', async (req, reply) => {
    const { id } = req.params as { id: string }
    const project = await getDb().collection('projects').findOne({ id })
    if (!project) return reply.code(404).send({ error: 'Project not found' })

    const dir = await resolveProjectDir({ project })
    const queuePath = join(dir, 'docs', 'tickets', 'queue.txt')
    const logsDir = join(dir, 'logs')

    const lockPath = join(logsDir, '.running')
    let isRunning = false
    try {
      await access(lockPath)
      isRunning = true
    } catch { /* no lock */ }

    try {
      const content = await readFile(queuePath, 'utf-8')
      const lines = content.split('\n').filter((l) => l.trim() !== '' && !l.trim().startsWith('#'))
      const tickets = await Promise.all(lines.map(async (line) => {
        const isCompleted = line.trimStart().startsWith('✅')
        const filename = line.replace(/^[✅❌]\s*/, '').trim()
        const ticketId = ticketIdFromFilename(filename)
        const title = filename.replace(/^T-\d+-/, '').replace(/^\d+-/, '').replace(/\.md$/, '').replace(/-/g, ' ')

        let runStatus: { phase: string; iteration: number } | null = null
        try {
          const statusRaw = await readFile(join(logsDir, `${ticketId}-status.json`), 'utf-8')
          const parsed = JSON.parse(statusRaw)
          runStatus = { phase: parsed.phase, iteration: parsed.iteration }
        } catch {
          // no status file yet
        }

        // Per-ticket effort marker (T-102), so the UI can badge the row. A
        // missing/unreadable ticket file is a null override, never a failed row.
        let effort: Effort | null = null
        try {
          const ticketContent = await readFile(join(dir, 'docs', 'tickets', filename), 'utf-8')
          effort = parseTicketEffort({ content: ticketContent })
        } catch {
          // ticket file missing or unreadable
        }

        return { filename, ticketId, title, completed: isCompleted, runStatus, effort }
      }))
      return { tickets, isRunning }
    } catch {
      return { tickets: [], isRunning }
    }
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
    // configured ticket-execution model (T-091) and effort (T-102) reach it through
    // the env. Effort is fixed at spawn — a project/global change applies from the
    // next run, while a per-ticket marker is read by the script per ticket.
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

      // Update queue.txt — replace old filename with new one
      const queuePath = join(ticketsDir, 'queue.txt')
      try {
        const queueContent = await readFile(queuePath, 'utf-8')
        const updatedQueue = queueContent
          .split('\n')
          .map((line) => {
            const trimmed = line.replace(/^✅\s*/, '').trim()
            if (trimmed === filename) {
              return line.replace(filename, newFilename)
            }
            return line
          })
          .join('\n')
        await writeFile(queuePath, updatedQueue, 'utf-8')
      } catch { /* no queue.txt */ }
    }

    return { ok: true }
  })

  // Delete ticket
  app.delete('/api/projects/:id/tickets/:filename', async (req, reply) => {
    const { id, filename } = req.params as { id: string; filename: string }
    const project = await getDb().collection('projects').findOne({ id })
    if (!project) return reply.code(404).send({ error: 'Project not found' })

    const dir = await resolveProjectDir({ project })
    const ticketsDir = join(dir, 'docs', 'tickets')

    // Delete the ticket file
    const ticketPath = join(ticketsDir, filename)
    try { await unlink(ticketPath) } catch { /* already gone */ }

    // Remove from queue.txt
    const queuePath = join(ticketsDir, 'queue.txt')
    try {
      const queueContent = await readFile(queuePath, 'utf-8')
      const updatedQueue = queueContent
        .split('\n')
        .filter((line) => {
          const trimmed = line.replace(/^✅\s*/, '').trim()
          return trimmed !== filename
        })
        .join('\n')
      await writeFile(queuePath, updatedQueue, 'utf-8')
    } catch { /* no queue.txt */ }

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
