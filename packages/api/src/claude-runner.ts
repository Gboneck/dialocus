import { spawn } from 'child_process'
import type { ChildProcess } from 'child_process'
import type { Mode, Message, Attachment } from '@dialocus/shared'
import { getDb } from './db.js'
import { getRedis } from './redis.js'

// Track active processes by turnKey so we can stop individual turns
const activeProcesses = new Map<string, ChildProcess>()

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

const DEV_FLOW_REMINDER = `[Remember: ALWAYS conduct a dialogue with the user before writing a ticket. The only time to skip dialogue is if explicitly instructed by the user. You spec, you don't implement. Save tickets to docs/tickets/.]`

function formatMessagesAsText(messages: Message[]): string {
  return messages.map((m) => {
    const prefix = m.role === 'user' ? 'User' : 'Assistant'
    return `${prefix}: ${m.content}`
  }).join('\n\n')
}

function buildClaudeArgs({ message, mode, sessionId, priorMessages, devServerLogPath, attachments }: {
  message: string
  mode: Mode
  sessionId: string | null
  priorMessages?: Message[]
  devServerLogPath?: string
  attachments?: Attachment[]
}): string[] {
  let userPrompt = message
  if (!sessionId && priorMessages && priorMessages.length > 0) {
    userPrompt = `Here is the conversation history so far:\n\n${formatMessagesAsText(priorMessages)}\n\n---\n\n${message}`
  }

  const attachmentsNote = attachments && attachments.length > 0
    ? `The user has attached the following file(s). Use the Read tool to read them before responding:\n${attachments.map((a) => `- ${a.filename} (path: ${a.path})`).join('\n')}\n\n`
    : ''

  const devServerNote = devServerLogPath
    ? `App is running. Combined dev server logs (frontend and backend output interleaved) are available at ${devServerLogPath}. The file may be large — grep or tail is recommended.\n\n`
    : ''

  const fullPrompt = DEV_FLOW_PREAMBLE + '\n\n' + userPrompt + '\n\n' + attachmentsNote + devServerNote + DEV_FLOW_REMINDER

  const args: string[] = [
    '--model', 'claude-opus-4-7',
    '-p', fullPrompt,
    '--output-format', 'stream-json',
    '--verbose',
  ]

  if (sessionId) {
    args.push('--resume', sessionId)
  }

  const modePrompt = mode === 'tech-lead'
    ? `You are in Tech Lead mode. You have read access to the full codebase. Read files as needed to answer questions and write precise specs.

Before speccing any work, read STANDARDS.md in full. Before speccing any UI work, also read FRONTEND.md in full. Do not write a ticket without having done this.

When writing tickets, use docs/tickets/TEMPLATE.md as the base. The ## Doc Changes and ## Changes sections in the template are mandatory — the executing agent must fill in ## Changes before closing the ticket.`
    : 'You are in Product Design mode. Focus on product strategy, UX decisions, and analysis. Read code only when needed for context.'
  args.push('--append-system-prompt', modePrompt)

  args.push('--permission-mode', 'bypassPermissions')
  args.push('--allowedTools', 'Read,Edit,Write,Bash,Glob,Grep')

  return args
}

function buildRecoveryPrompt({ messages }: { messages: Message[] }): string {
  return `Here is the conversation history so far:\n\n${formatMessagesAsText(messages)}\n\nPlease continue from where we left off.`
}

function streamKey(turnKey: string): string {
  return `turn:${turnKey}:log`
}

function pubsubChannel(turnKey: string): string {
  return `turn:${turnKey}`
}

async function publishEvent(turnKey: string, type: string, data: Record<string, unknown>): Promise<void> {
  const redis = getRedis()
  const key = streamKey(turnKey)
  const payload = JSON.stringify(data)
  // Dual publish: stream for replay, pub/sub for real-time
  await redis.xadd(key, '*', 'type', type, 'data', payload)
  await redis.expire(key, 3600) // 1 hour TTL
  await redis.publish(pubsubChannel(turnKey), JSON.stringify({ type, data: payload }))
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

interface RunClaudeOptions {
  turnKey: string
  threadId: string
  message: string
  mode: Mode
  sessionId: string | null
  cwd: string
  priorMessages?: Message[]
  devServerLogPath?: string
  attachments?: Attachment[]
}

export async function runClaude({ turnKey, threadId, message, mode, sessionId, cwd, priorMessages, devServerLogPath, attachments }: RunClaudeOptions): Promise<void> {
  const args = buildClaudeArgs({ message, mode, sessionId, priorMessages, devServerLogPath, attachments })

  const spawnProcess = ({ cliArgs, isRecovery }: { cliArgs: string[]; isRecovery: boolean }): Promise<void> => {
    return new Promise<void>((resolve) => {
      const child = spawn('claude', cliArgs, {
        cwd,
        stdio: ['pipe', 'pipe', 'pipe'],
        env: { ...process.env },
        detached: true,
      })
      // Don't let the child keep the parent alive
      child.unref()
      activeProcesses.set(turnKey, child)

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
              turnKey,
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
        if (text.includes('session') && (text.includes('not found') || text.includes('error'))) {
          resumeFailed = true
        }
      })

      child.on('close', async (code) => {
        activeProcesses.delete(turnKey)

        // Process remaining buffer
        if (buffer.trim()) {
          try {
            const event = JSON.parse(buffer)
            handleStreamEvent({
              event,
              turnKey,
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
          console.log(`Session resume failed for thread ${threadId}, attempting recovery...`)
          const freshThread = await getDb().collection('threads').findOne({ id: threadId })
          const messages = (freshThread?.messages ?? []) as Message[]
          const recoveryPrompt = buildRecoveryPrompt({ messages })
          const recoveryArgs = buildClaudeArgs({ message: recoveryPrompt, mode, sessionId: null })
          spawnProcess({ cliArgs: recoveryArgs, isRecovery: true }).then(resolve)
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
            { id: threadId },
            {
              $push: { messages: assistantMessage } as any,
              $set: {
                updatedAt: new Date().toISOString(),
                ...(newSessionId ? { claudeSessionId: newSessionId } : {}),
              },
            },
          )
          await publishEvent(turnKey, 'assistant-message', assistantMessage)
        } else if (newSessionId) {
          await getDb().collection('threads').updateOne(
            { id: threadId },
            { $set: { claudeSessionId: newSessionId, updatedAt: new Date().toISOString() } },
          )
        }

        if (code !== 0 && !resumeFailed) {
          await publishEvent(turnKey, 'error', { error: `Claude exited with code ${code}` })
        }

        await publishEvent(turnKey, 'done', {})
        resolve()
      })

      child.on('error', async (err) => {
        activeProcesses.delete(turnKey)
        await publishEvent(turnKey, 'error', { error: err.message })
        await publishEvent(turnKey, 'done', {})
        resolve()
      })
    })
  }

  await spawnProcess({ cliArgs: args, isRecovery: false })
}

function handleStreamEvent({ event, turnKey, onText, onFullText, onSessionId, onResumeFailed, onDelta }: {
  event: any
  turnKey: string
  onText: (text: string) => void
  onFullText: (text: string) => void
  onSessionId: (sid: string) => void
  onResumeFailed: () => void
  onDelta: () => void
}): void {
  if (event.type === 'system' && event.session_id) {
    onSessionId(event.session_id)
  }

  if (event.type === 'assistant' && event.message?.content) {
    const content = event.message.content
    if (Array.isArray(content)) {
      for (const block of content) {
        if (block.type === 'tool_use') {
          const tool = block.name ?? 'Tool'
          const input = formatToolInput(tool, block.input)
          publishEvent(turnKey, 'tool-activity', { tool, input, status: 'running' })
        }
      }
      if (!event.partial) {
        const text = content
          .filter((block: any) => block.type === 'text' && block.text)
          .map((block: any) => block.text)
          .join('')
        if (text) {
          onFullText(text)
        }
      }
    }
  }

  if (event.type === 'user' && event.message?.content) {
    const hasToolResult = Array.isArray(event.message.content)
      && event.message.content.some((b: any) => b.type === 'tool_result')
    if (hasToolResult) {
      publishEvent(turnKey, 'tool-activity', { status: 'done' })
    }
  }

  if (event.type === 'error') {
    const msg = event.error?.message ?? event.message ?? 'Unknown error'
    publishEvent(turnKey, 'error', { error: msg })
    if (msg.includes('session') && (msg.includes('not found') || msg.includes('expired'))) {
      onResumeFailed()
    }
  }

  if (event.type === 'result') {
    if (event.session_id) {
      onSessionId(event.session_id)
    }
  }
}

export function summarizeMessages(messages: Message[], cwd: string): Promise<string> {
  const formatted = formatMessagesAsText(messages)
  const prompt = `Summarize the following conversation into a concise but comprehensive context summary. This summary will replace the full conversation history — a future session will read only this summary plus the last few messages, so include all important decisions, context, conclusions, and open questions.

Start with "**Context Summary**" as the heading.

<conversation>
${formatted}
</conversation>`

  const args: string[] = [
    '--model', 'claude-opus-4-7',
    '-p', prompt,
    '--output-format', 'stream-json',
    '--verbose',
    '--permission-mode', 'bypassPermissions',
    '--allowedTools', 'Read',
  ]

  return new Promise<string>((resolve, reject) => {
    const child = spawn('claude', args, {
      cwd,
      stdio: ['pipe', 'pipe', 'pipe'],
      env: { ...process.env },
    })

    let buffer = ''
    let fullText = ''
    let receivedDeltas = false

    child.stdout?.on('data', (data: Buffer) => {
      buffer += data.toString()
      const lines = buffer.split('\n')
      buffer = lines.pop() ?? ''

      for (const line of lines) {
        if (!line.trim()) continue
        try {
          const event = JSON.parse(line)

          // Extract text using the same pattern as handleStreamEvent
          if (event.type === 'assistant' && event.message?.content) {
            const content = event.message.content
            if (Array.isArray(content) && !event.partial) {
              const text = content
                .filter((block: any) => block.type === 'text' && block.text)
                .map((block: any) => block.text)
                .join('')
              if (text) {
                if (!receivedDeltas) fullText = text
              }
            }
          }
        } catch {
          // Not valid JSON, skip
        }
      }
    })

    child.stderr?.on('data', (data: Buffer) => {
      console.error(`[summarize stderr] ${data.toString()}`)
    })

    child.on('close', (code) => {
      // Process remaining buffer
      if (buffer.trim()) {
        try {
          const event = JSON.parse(buffer)
          if (event.type === 'assistant' && event.message?.content) {
            const content = event.message.content
            if (Array.isArray(content) && !event.partial) {
              const text = content
                .filter((block: any) => block.type === 'text' && block.text)
                .map((block: any) => block.text)
                .join('')
              if (text) {
                if (!receivedDeltas) fullText = text
              }
            }
          }
        } catch { /* ignore */ }
      }

      if (!fullText) {
        reject(new Error(`Summarization failed: no output (exit code ${code})`))
        return
      }
      resolve(fullText)
    })

    child.on('error', (err) => {
      reject(new Error(`Summarization spawn error: ${err.message}`))
    })
  })
}

export function stopAllChatProcesses(): void {
  for (const proc of activeProcesses.values()) {
    if (!proc.killed) proc.kill('SIGTERM')
  }
  activeProcesses.clear()
}

export async function stopTurn({ turnKey, threadId }: { turnKey: string; threadId: string }): Promise<boolean> {
  const child = activeProcesses.get(turnKey)
  if (!child) return false

  child.kill('SIGTERM')
  activeProcesses.delete(turnKey)

  const db = getDb()

  // Null out session so next message starts fresh
  await db.collection('threads').updateOne(
    { id: threadId },
    { $set: { claudeSessionId: null } },
  )

  // Pop the last message only if it's a user message (the one we're discarding)
  const thread = await db.collection('threads').findOne({ id: threadId })
  const messages = (thread?.messages ?? []) as Message[]
  if (messages.length > 0 && messages[messages.length - 1].role === 'user') {
    await db.collection('threads').updateOne(
      { id: threadId },
      { $pop: { messages: 1 } },
    )
  }

  // Signal done so the WebSocket closes cleanly
  await publishEvent(turnKey, 'done', {})

  return true
}
