import type { FastifyInstance } from 'fastify'
import { spawn } from 'child_process'
import type { ChildProcess } from 'child_process'
import { SendMessageSchema } from '@dialocus/shared'
import type { Mode, Message } from '@dialocus/shared'
import { getDb } from '../db.js'

// Track active processes so we can clean up on shutdown
const activeProcesses = new Set<ChildProcess>()

const DEV_FLOW_PREAMBLE = `## Development Process
Our workflow is:
1. Dialogue — explore requirements, edge cases, constraints through conversation
2. Tickets — compress decisions into specs saved as docs/tickets/*.md with queue.txt ordering
3. Agents execute — run-tickets.sh spawns coding agents per ticket
4. Review and iterate

You are a thinking partner. You read code to understand context. You do NOT write or edit code directly.

When work is identified:
- Write a clear ticket spec to docs/tickets/
- Add the filename to docs/tickets/queue.txt
- The ticket will be executed by a coding agent separately`

const DEV_FLOW_REMINDER = `[Remember: dialogue first, then tickets. You spec, you don't implement. Save tickets to docs/tickets/.]`

function buildClaudeArgs({ message, mode, sessionId }: {
  message: string
  mode: Mode
  sessionId: string | null
}): string[] {
  // Construct the full prompt with dev flow bookends
  const fullPrompt = DEV_FLOW_PREAMBLE + '\n\n' + message + '\n\n' + DEV_FLOW_REMINDER

  const args: string[] = [
    '-p', fullPrompt,
    '--output-format', 'stream-json',
    '--verbose',
  ]

  if (sessionId) {
    args.push('--resume', sessionId)
  }

  // Mode-specific system prompt
  const modePrompt = mode === 'tech-lead'
    ? 'You are in Tech Lead mode. You have read access to the full codebase. Read files as needed to answer questions and write precise specs.'
    : 'You are in Product Design mode. Focus on product strategy, UX decisions, and analysis. Read code only when needed for context.'
  args.push('--append-system-prompt', modePrompt)

  args.push('--permission-mode', 'bypassPermissions')
  args.push('--allowedTools', 'Read,Edit,Write,Bash,Glob,Grep')

  return args
}

function buildRecoveryPrompt({ messages }: { messages: Message[] }): string {
  const lines = messages.map((m) => {
    const prefix = m.role === 'user' ? 'User' : 'Assistant'
    return `${prefix}: ${m.content}`
  })
  return `Here is the conversation history so far:\n\n${lines.join('\n\n')}\n\nPlease continue from where we left off.`
}

export function registerChatRoutes({ app }: { app: FastifyInstance }): void {
  app.post('/api/threads/:id/messages', async (req, reply) => {
    const { id } = req.params as { id: string }
    const input = SendMessageSchema.parse(req.body)

    const thread = await getDb().collection('threads').findOne({ id })
    if (!thread) return reply.code(404).send({ error: 'Thread not found' })

    const project = await getDb().collection('projects').findOne({ id: thread.projectId })
    if (!project) return reply.code(404).send({ error: 'Project not found' })

    const mode = thread.mode as Mode
    const cwd = (project.workingDirectory ?? project.directory) as string

    // Store user message
    const userMessage: Message = {
      role: 'user',
      content: input.content,
      timestamp: new Date().toISOString(),
    }
    await getDb().collection('threads').updateOne(
      { id },
      {
        $push: { messages: userMessage } as any,
        $set: { updatedAt: new Date().toISOString() },
      },
    )

    // Set up SSE
    reply.raw.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
      Connection: 'keep-alive',
    })

    reply.raw.write(`event: user-message\ndata: ${JSON.stringify(userMessage)}\n\n`)

    // Spawn claude CLI
    const sessionId = thread.claudeSessionId as string | null
    const args = buildClaudeArgs({ message: input.content, mode, sessionId })

    const spawnClaude = ({ cliArgs, isRecovery }: { cliArgs: string[]; isRecovery: boolean }) => {
      return new Promise<void>((resolve) => {
        const child = spawn('claude', cliArgs, {
          cwd,
          stdio: ['pipe', 'pipe', 'pipe'],
          env: { ...process.env },
        })
        activeProcesses.add(child)

        let buffer = ''
        let fullAssistantText = ''
        let newSessionId: string | null = null
        let resumeFailed = false
        let receivedDeltas = false

        child.stdout?.on('data', (data: Buffer) => {
          buffer += data.toString()
          const lines = buffer.split('\n')
          buffer = lines.pop() ?? ''

          for (const line of lines) {
            if (!line.trim()) continue
            try {
              const event = JSON.parse(line)
              handleStreamEvent({
                event,
                reply: reply.raw,
                onText: (text) => { fullAssistantText += text },
                onFullText: (text) => { if (!receivedDeltas) fullAssistantText = text },
                onSessionId: (sid) => { newSessionId = sid },
                onResumeFailed: () => { resumeFailed = true },
                onDelta: () => { receivedDeltas = true },
              })
            } catch {
              // Not valid JSON, skip
            }
          }
        })

        child.stderr?.on('data', (data: Buffer) => {
          const text = data.toString()
          console.error(`[claude stderr] ${text}`)
          // Check for resume failure indicators
          if (text.includes('session') && (text.includes('not found') || text.includes('error'))) {
            resumeFailed = true
          }
        })

        child.on('close', async (code) => {
          activeProcesses.delete(child)

          // Process remaining buffer
          if (buffer.trim()) {
            try {
              const event = JSON.parse(buffer)
              handleStreamEvent({
                event,
                reply: reply.raw,
                onText: (text) => { fullAssistantText += text },
                onFullText: (text) => { if (!receivedDeltas) fullAssistantText = text },
                onSessionId: (sid) => { newSessionId = sid },
                onResumeFailed: () => { resumeFailed = true },
                onDelta: () => { receivedDeltas = true },
              })
            } catch { /* ignore */ }
          }

          // Session recovery: if resume failed and this isn't already a recovery attempt
          if (resumeFailed && !isRecovery && sessionId) {
            console.log(`Session resume failed for thread ${id}, attempting recovery...`)
            const freshThread = await getDb().collection('threads').findOne({ id })
            const messages = (freshThread?.messages ?? []) as Message[]
            const recoveryPrompt = buildRecoveryPrompt({ messages })
            const recoveryArgs = buildClaudeArgs({ message: recoveryPrompt, mode, sessionId: null })
            spawnClaude({ cliArgs: recoveryArgs, isRecovery: true }).then(resolve)
            return
          }

          // Store assistant message if we got content
          if (fullAssistantText) {
            const assistantMessage: Message = {
              role: 'assistant',
              content: fullAssistantText,
              timestamp: new Date().toISOString(),
            }
            await getDb().collection('threads').updateOne(
              { id },
              {
                $push: { messages: assistantMessage } as any,
                $set: {
                  updatedAt: new Date().toISOString(),
                  ...(newSessionId ? { claudeSessionId: newSessionId } : {}),
                },
              },
            )
            reply.raw.write(`event: assistant-message\ndata: ${JSON.stringify(assistantMessage)}\n\n`)
          } else if (newSessionId) {
            // Update session ID even if no content
            await getDb().collection('threads').updateOne(
              { id },
              { $set: { claudeSessionId: newSessionId, updatedAt: new Date().toISOString() } },
            )
          }

          if (code !== 0 && !resumeFailed) {
            reply.raw.write(`event: error\ndata: ${JSON.stringify({ error: `Claude exited with code ${code}` })}\n\n`)
          }

          reply.raw.write(`event: done\ndata: {}\n\n`)
          reply.raw.end()
          resolve()
        })

        child.on('error', (err) => {
          activeProcesses.delete(child)
          reply.raw.write(`event: error\ndata: ${JSON.stringify({ error: err.message })}\n\n`)
          reply.raw.write(`event: done\ndata: {}\n\n`)
          reply.raw.end()
          resolve()
        })

        // Handle client disconnect
        req.raw.on('close', () => {
          if (!child.killed) {
            child.kill('SIGTERM')
          }
        })
      })
    }

    await spawnClaude({ cliArgs: args, isRecovery: false })
  })
}

function handleStreamEvent({ event, reply, onText, onFullText, onSessionId, onResumeFailed, onDelta }: {
  event: any
  reply: any
  onText: (text: string) => void
  onFullText: (text: string) => void
  onSessionId: (sid: string) => void
  onResumeFailed: () => void
  onDelta: () => void
}): void {
  // stream-json format from Claude CLI
  // Events have a type field: "system", "assistant", "result", etc.

  if (event.type === 'system' && event.session_id) {
    onSessionId(event.session_id)
  }

  // Content block delta (streaming partial text) — primary source of streamed text
  if (event.type === 'content_block_delta') {
    const delta = event.delta
    if (delta?.type === 'text_delta' && delta.text) {
      onDelta()
      onText(delta.text)
      reply.write(`event: assistant-chunk\ndata: ${JSON.stringify({ content: delta.text })}\n\n`)
    }
  }

  // Final assistant message — used for bookkeeping only (fallback text if no deltas received)
  if (event.type === 'assistant' && !event.partial && event.message) {
    const content = event.message.content
    if (Array.isArray(content)) {
      const text = content
        .filter((block: any) => block.type === 'text' && block.text)
        .map((block: any) => block.text)
        .join('')
      if (text) {
        onFullText(text)
      }
    }
  }

  // Error events
  if (event.type === 'error') {
    const msg = event.error?.message ?? event.message ?? 'Unknown error'
    reply.write(`event: error\ndata: ${JSON.stringify({ error: msg })}\n\n`)
    if (msg.includes('session') && (msg.includes('not found') || msg.includes('expired'))) {
      onResumeFailed()
    }
  }

  // Tool use — forward activity events so the frontend can show status
  if (event.type === 'content_block_start' && event.content_block?.type === 'tool_use') {
    const tool = event.content_block.name ?? 'Tool'
    const input = formatToolInput(tool, event.content_block.input)
    reply.write(`event: tool-activity\ndata: ${JSON.stringify({ tool, input, status: 'running' })}\n\n`)
  }

  if (event.type === 'content_block_stop') {
    // We don't know the tool name here, but frontend only needs the status change
    reply.write(`event: tool-activity\ndata: ${JSON.stringify({ status: 'done' })}\n\n`)
  }

  // Result event (final) — session_id extraction only
  if (event.type === 'result') {
    if (event.session_id) {
      onSessionId(event.session_id)
    }
  }
}

function formatToolInput(tool: string, input: any): string {
  if (!input) return ''
  switch (tool) {
    case 'Read':
    case 'Write':
    case 'Edit':
      return input.file_path ?? ''
    case 'Bash':
      return (input.command ?? '').slice(0, 80)
    case 'Glob':
      return input.pattern ?? ''
    case 'Grep':
      return input.pattern ?? ''
    default:
      return ''
  }
}

export function stopAllChatProcesses(): void {
  for (const proc of activeProcesses) {
    if (!proc.killed) proc.kill('SIGTERM')
  }
  activeProcesses.clear()
}
