import type { FastifyInstance } from 'fastify'
import { spawn, exec, type ChildProcess } from 'node:child_process'
import { readFile, writeFile } from 'node:fs/promises'
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { getDb } from '../db.js'

interface TicketInfo {
  filename: string
  id: string
  title: string
  status: 'done' | 'pending' | 'running'
  content: string
}

interface RunningTicket {
  ticketId: string
  process: ChildProcess
  log: string[]
  listeners: Set<(chunk: string) => void>
}

const runningTickets = new Map<string, RunningTicket>()

function col() {
  return getDb().collection('projects')
}

function ticketIdFromFilename({ filename }: { filename: string }): string {
  const match = filename.match(/^(T-\d+)/)
  return match?.[1] ?? filename
}

function ticketTitleFromFilename({ filename }: { filename: string }): string {
  return filename.replace(/^T-\d+-/, '').replace(/\.md$/, '').replace(/-/g, ' ')
}

function trimHandoff({ content }: { content: string }): string {
  const headers = [...content.matchAll(/^## T-/gm)]
  if (headers.length <= 5) return content

  const sixthIndex = headers[5].index!
  return content.slice(0, sixthIndex).trimEnd()
}

function assemblePrompt({ claudeMd, handoff, ticketContent, ticketId }: {
  claudeMd: string
  handoff: string | null
  ticketContent: string
  ticketId: string
}): string {
  let prompt = claudeMd + '\n\n'

  if (handoff) {
    prompt += '# Previous Work Context (HANDOFF.md)\n\n'
    prompt += trimHandoff({ content: handoff })
    prompt += '\n\n'
  }

  prompt += ticketContent + '\n\n'

  prompt += `## Required: When Finished
1. Ensure \`tsc --noEmit\` passes with zero errors
2. Prepend a handoff entry to \`docs/HANDOFF.md\` with this format:
   \`\`\`
   ## ${ticketId}: [ticket title]
   **Date:** [current date]
   **Built:** [one paragraph summary]
   **Files changed:** [list of created/modified files]
   **Patterns/decisions:** [anything the next task should know]
   **Gotchas:** [incomplete work, known issues, tricky bits]
   ---
   \`\`\`
3. Run this command to signal completion:
   openclaw system event --text "Done: ${ticketId} [brief summary]" --mode now`

  return prompt
}

async function parseQueue({ workingDir }: { workingDir: string }): Promise<TicketInfo[]> {
  const queuePath = path.join(workingDir, 'docs/tickets/queue.txt')
  const ticketsDir = path.join(workingDir, 'docs/tickets')

  if (!existsSync(queuePath)) return []

  const queueContent = await readFile(queuePath, 'utf-8')
  const lines = queueContent.split('\n')

  const tickets: TicketInfo[] = []

  for (const line of lines) {
    const trimmed = line.trim()
    if (!trimmed || trimmed.startsWith('#')) continue

    const isDone = trimmed.startsWith('\u2705')
    const filename = isDone ? trimmed.replace(/^\u2705\s*/, '') : trimmed

    const ticketId = ticketIdFromFilename({ filename })
    const title = ticketTitleFromFilename({ filename })

    let content = ''
    const ticketPath = path.join(ticketsDir, filename)
    if (existsSync(ticketPath)) {
      content = await readFile(ticketPath, 'utf-8')
    }

    tickets.push({
      filename,
      id: ticketId,
      title,
      status: isDone ? 'done' : 'pending',
      content,
    })
  }

  return tickets
}

async function markComplete({ workingDir, filename }: { workingDir: string; filename: string }): Promise<void> {
  const queuePath = path.join(workingDir, 'docs/tickets/queue.txt')
  const content = await readFile(queuePath, 'utf-8')
  const lines = content.split('\n')
  const updated = lines.map((line) => {
    if (line.trim() === filename) return `\u2705 ${filename}`
    return line
  })
  await writeFile(queuePath, updated.join('\n'), 'utf-8')
}

function hashFile({ filePath }: { filePath: string }): string | null {
  if (!existsSync(filePath)) return null
  return crypto.createHash('md5').update(readFileSync(filePath)).digest('hex')
}

function execAsync({ command, cwd }: { command: string; cwd: string }): Promise<string> {
  return new Promise((resolve, reject) => {
    exec(command, { cwd }, (err, stdout, stderr) => {
      if (err) reject(err)
      else resolve(stdout)
    })
  })
}

async function runTicket({ projectId, workingDir, ticket }: {
  projectId: string
  workingDir: string
  ticket: TicketInfo
}): Promise<void> {
  const ticketId = ticket.id
  const ticketTitle = ticket.title
  const ticketsDir = path.join(workingDir, 'docs/tickets')
  const handoffPath = path.join(workingDir, 'docs/HANDOFF.md')
  const claudeMdPath = path.join(workingDir, 'CLAUDE.md')

  const claudeMd = existsSync(claudeMdPath) ? await readFile(claudeMdPath, 'utf-8') : ''
  const handoff = existsSync(handoffPath) ? await readFile(handoffPath, 'utf-8') : null
  const ticketContent = await readFile(path.join(ticketsDir, ticket.filename), 'utf-8')

  const prompt = assemblePrompt({ claudeMd, handoff, ticketContent, ticketId })

  const handoffBefore = hashFile({ filePath: handoffPath })

  const child = spawn('claude', ['--permission-mode', 'bypassPermissions', '--print', prompt], {
    cwd: workingDir,
    stdio: ['pipe', 'pipe', 'pipe'],
    env: { ...process.env },
  })

  const running: RunningTicket = {
    ticketId,
    process: child,
    log: [],
    listeners: new Set(),
  }
  runningTickets.set(projectId, running)

  const onData = (data: Buffer) => {
    const text = data.toString()
    running.log.push(text)
    for (const listener of running.listeners) {
      listener(text)
    }
  }

  child.stdout?.on('data', onData)
  child.stderr?.on('data', onData)

  await new Promise<void>((resolve, reject) => {
    child.on('close', (code) => {
      if (code !== 0) reject(new Error(`Agent exited with code ${code}`))
      else resolve()
    })
    child.on('error', reject)
  })

  // Check if handoff was updated
  const handoffAfter = hashFile({ filePath: handoffPath })
  if (handoffBefore === handoffAfter) {
    // Recovery: ask claude to write the handoff
    const recoveryPrompt = `Read the git diff (run git diff) and write a handoff entry to docs/HANDOFF.md following this format:

## ${ticketId}: ${ticketTitle}
**Date:** ${new Date().toISOString().split('T')[0]}
**Built:** [one paragraph summary of what the diff shows]
**Files changed:** [list files from the diff]
**Patterns/decisions:** [anything notable]
**Gotchas:** [any issues]
---

Prepend the entry to the top of docs/HANDOFF.md (create it if it doesn't exist).`

    const recoveryChild = spawn('claude', ['--permission-mode', 'bypassPermissions', '--print', recoveryPrompt], {
      cwd: workingDir,
      stdio: ['pipe', 'pipe', 'pipe'],
      env: { ...process.env },
    })

    recoveryChild.stdout?.on('data', onData)
    recoveryChild.stderr?.on('data', onData)

    await new Promise<void>((resolve) => {
      recoveryChild.on('close', () => resolve())
      recoveryChild.on('error', () => resolve())
    })
  }

  // Git commit
  try {
    await execAsync({ command: 'git add -A', cwd: workingDir })
    await execAsync({ command: `git commit -m "${ticketId}: ${ticketTitle}"`, cwd: workingDir })
  } catch {
    // Nothing to commit
  }

  // Mark complete in queue
  await markComplete({ workingDir, filename: ticket.filename })

  runningTickets.delete(projectId)
}

export function registerTicketRoutes({ app }: { app: FastifyInstance }): void {
  // List tickets from queue
  app.get('/api/projects/:id/tickets', async (req, reply) => {
    const { id } = req.params as { id: string }
    const project = await col().findOne({ id })
    if (!project) return reply.code(404).send({ error: 'Project not found' })
    if (!project.workingDirectory) return reply.code(400).send({ error: 'No working directory' })

    const tickets = await parseQueue({ workingDir: project.workingDirectory })

    // Overlay running status
    const running = runningTickets.get(id)
    if (running) {
      for (const t of tickets) {
        if (t.id === running.ticketId) t.status = 'running'
      }
    }

    return tickets
  })

  // Run ticket(s)
  app.post('/api/projects/:id/tickets/run', async (req, reply) => {
    const { id } = req.params as { id: string }
    const body = req.body as { ticket?: string; all?: boolean }
    const project = await col().findOne({ id })
    if (!project) return reply.code(404).send({ error: 'Project not found' })
    if (!project.workingDirectory) return reply.code(400).send({ error: 'No working directory' })

    if (runningTickets.has(id)) {
      return reply.code(409).send({ error: 'A ticket is already running for this project' })
    }

    const tickets = await parseQueue({ workingDir: project.workingDirectory })
    const pending = tickets.filter((t) => t.status === 'pending')

    if (pending.length === 0) {
      return reply.code(400).send({ error: 'No pending tickets' })
    }

    let toRun: TicketInfo[]

    if (body.ticket) {
      const found = pending.find((t) => t.id === body.ticket || t.filename === body.ticket)
      if (!found) return reply.code(404).send({ error: `Ticket ${body.ticket} not found or already done` })
      toRun = [found]
    } else if (body.all) {
      toRun = pending
    } else {
      toRun = [pending[0]]
    }

    // Run sequentially in background
    const runAll = async () => {
      for (const ticket of toRun) {
        try {
          await runTicket({ projectId: id, workingDir: project.workingDirectory, ticket })
        } catch (err) {
          console.error(`Ticket ${ticket.id} failed:`, err)
          runningTickets.delete(id)
          break
        }
      }
    }

    runAll().catch((err) => {
      console.error('Ticket run failed:', err)
      runningTickets.delete(id)
    })

    return { started: true, tickets: toRun.map((t) => t.id) }
  })

  // SSE log stream
  app.get('/api/projects/:id/tickets/log', async (req, reply) => {
    const { id } = req.params as { id: string }

    reply.raw.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
      Connection: 'keep-alive',
    })

    const running = runningTickets.get(id)
    if (!running) {
      reply.raw.write(`event: done\ndata: {}\n\n`)
      reply.raw.end()
      return reply
    }

    // Send existing log
    for (const chunk of running.log) {
      reply.raw.write(`event: log\ndata: ${JSON.stringify({ text: chunk })}\n\n`)
    }

    // Stream new chunks
    const listener = (chunk: string) => {
      try {
        reply.raw.write(`event: log\ndata: ${JSON.stringify({ text: chunk })}\n\n`)
      } catch {
        running.listeners.delete(listener)
      }
    }
    running.listeners.add(listener)

    // Clean up on disconnect
    req.raw.on('close', () => {
      running.listeners.delete(listener)
    })

    // When process ends, send done
    running.process.on('close', () => {
      try {
        reply.raw.write(`event: done\ndata: {}\n\n`)
        reply.raw.end()
      } catch {
        // Already closed
      }
    })

    return reply
  })
}

export function stopAllTicketProcesses(): void {
  for (const [id, running] of runningTickets) {
    running.process.kill('SIGTERM')
    runningTickets.delete(id)
  }
}
