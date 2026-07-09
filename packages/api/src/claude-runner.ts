import { spawn } from 'child_process'
import type { ChildProcess } from 'child_process'
import { z } from 'zod'
import type { Mode, Message, Attachment, Effort } from '@dialocus/shared'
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
- The ticket will be executed by a coding agent separately

There are two ticket lists. The runner only ever executes docs/tickets/queue.txt. A ticket that should be specced but deliberately not scheduled — risky work, someday-maybes, anything awaiting a decision — goes in docs/tickets/backlog.txt instead, and runs only once a human promotes it into the queue.

A ticket number means "scheduled to run". Only a ticket listed in queue.txt gets one: name its file T-NNN-<slug>.md and title it "# T-NNN: Title". A ticket written straight to backlog.txt is born unnumbered — name its file <slug>.md and title it "# Title". Never pick a number for a backlog ticket; promoting it assigns the next free one and renames the file.`

const DEV_FLOW_REMINDER = `[Remember: ALWAYS conduct a dialogue with the user before writing a ticket. The only time to skip dialogue is if explicitly instructed by the user. You spec, you don't implement. Save tickets to docs/tickets/. Never edit a ticket marked ✅ done — new work = new ticket.]`

const NON_INTERACTIVE_NOTE = `[This turn runs non-interactively: there is no channel to answer a mid-turn tool prompt, so do not attempt to call any tool that asks the user a question — such a call cannot be answered and will stall the turn. Asking the user questions is encouraged when you genuinely need a decision (especially before writing a ticket), but ask them as plain text in your reply. The user's next message is their answer, and the conversation continues normally.]`

function formatMessagesAsText(messages: Message[]): string {
  return messages.map((m) => {
    const prefix = m.role === 'user' ? 'User' : 'Assistant'
    return `${prefix}: ${m.content}`
  }).join('\n\n')
}

export function buildClaudeArgs({ message, mode, model, effort, sessionId, priorMessages, devServerLogPath, attachments }: {
  message: string
  mode: Mode
  model: string
  effort: Effort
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

  const fullPrompt = DEV_FLOW_PREAMBLE + '\n\n' + userPrompt + '\n\n' + attachmentsNote + devServerNote + DEV_FLOW_REMINDER + '\n\n' + NON_INTERACTIVE_NOTE

  const args: string[] = [
    '--model', model,
    '--effort', effort,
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

Tickets marked ✅ in docs/tickets/queue.txt, or already implemented/committed, are DONE and immutable — never edit a completed ticket. Before creating or editing any ticket, check its ✅ status in queue.txt. New work on a shipped feature means a NEW ticket, never an edit to the old one.

List a new ticket in docs/tickets/queue.txt when it should run next, or in docs/tickets/backlog.txt when it should stay parked until a human promotes it. If the user says a ticket is risky, speculative, or not ready to execute, put it in the backlog and say so.

A ticket number means "scheduled to run", so only queued tickets carry one. A ticket you list in queue.txt is named T-NNN-<slug>.md with the heading "# T-NNN: Title", where NNN is one past the highest number anywhere in queue.txt (including ✅/❌ lines) — numbers are never reused. A ticket you list in backlog.txt is named <slug>.md with the heading "# Title", with no number at all: promotion assigns one and renames the file, so choosing a number for a parked ticket would only be wrong later.

When writing tickets, use docs/tickets/TEMPLATE.md as the base. The ## Doc Changes and ## Changes sections in the template are mandatory — the executing agent must fill in ## Changes before closing the ticket.`
    : 'You are in Product Design mode. Focus on product strategy, UX decisions, and analysis. Read code only when needed for context.'
  args.push('--append-system-prompt', modePrompt)

  args.push('--permission-mode', 'bypassPermissions')
  args.push('--allowedTools', 'Read,Edit,Write,Bash,Glob,Grep')
  args.push('--disallowedTools', 'AskUserQuestion')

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
  model: string
  effort: Effort
  sessionId: string | null
  cwd: string
  priorMessages?: Message[]
  devServerLogPath?: string
  attachments?: Attachment[]
}

export async function runClaude({ turnKey, threadId, message, mode, model, effort, sessionId, cwd, priorMessages, devServerLogPath, attachments }: RunClaudeOptions): Promise<void> {
  const args = buildClaudeArgs({ message, mode, model, effort, sessionId, priorMessages, devServerLogPath, attachments })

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
          const recoveryArgs = buildClaudeArgs({ message: recoveryPrompt, mode, model, effort, sessionId: null })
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

export function summarizeMessages({ messages, cwd, model }: { messages: Message[]; cwd: string; model: string }): Promise<string> {
  const formatted = formatMessagesAsText(messages)
  const prompt = `Summarize the following conversation into a concise but comprehensive context summary. This summary will replace the full conversation history — a future session will read only this summary plus the last few messages, so include all important decisions, context, conclusions, and open questions.

Start with "**Context Summary**" as the heading.

<conversation>
${formatted}
</conversation>`

  const args: string[] = [
    '--model', model,
    '-p', prompt,
    '--output-format', 'stream-json',
    '--verbose',
    '--permission-mode', 'bypassPermissions',
    '--allowedTools', 'Read',
    '--disallowedTools', 'AskUserQuestion',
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

// Shared one-shot spawn: run `claude` headless, collect the final assistant text,
// resolve on close. Same spawn/parse shape as summarizeMessages. `timeoutMs`, when
// set, kills the child and rejects if it hasn't closed in time (used by the model
// probe so a hung spawn falls back to the static list rather than hanging the UI).
function collectAssistantText({ args, cwd, label, timeoutMs }: { args: string[]; cwd: string; label: string; timeoutMs?: number }): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    const child = spawn('claude', args, {
      cwd,
      stdio: ['pipe', 'pipe', 'pipe'],
      env: { ...process.env },
    })

    const timer = timeoutMs
      ? setTimeout(() => { if (!child.killed) child.kill('SIGTERM'); reject(new Error(`${label} timed out after ${timeoutMs}ms`)) }, timeoutMs)
      : null

    let buffer = ''
    let fullText = ''
    let receivedDeltas = false

    const extract = (line: string) => {
      try {
        const event = JSON.parse(line)
        if (event.type === 'assistant' && event.message?.content) {
          const content = event.message.content
          if (Array.isArray(content) && !event.partial) {
            const text = content
              .filter((block: any) => block.type === 'text' && block.text)
              .map((block: any) => block.text)
              .join('')
            if (text && !receivedDeltas) fullText = text
          }
        }
      } catch {
        // Not valid JSON, skip
      }
    }

    child.stdout?.on('data', (data: Buffer) => {
      buffer += data.toString()
      const lines = buffer.split('\n')
      buffer = lines.pop() ?? ''
      for (const line of lines) {
        if (line.trim()) extract(line)
      }
    })

    child.stderr?.on('data', (data: Buffer) => {
      console.error(`[${label} stderr] ${data.toString()}`)
    })

    child.on('close', (code) => {
      if (timer) clearTimeout(timer)
      if (buffer.trim()) extract(buffer)
      if (!fullText) {
        reject(new Error(`${label} failed: no output (exit code ${code})`))
        return
      }
      resolve(fullText)
    })

    child.on('error', (err) => {
      if (timer) clearTimeout(timer)
      reject(new Error(`${label} spawn error: ${err.message}`))
    })
  })
}

const ProposalDraftArraySchema = z.array(z.object({
  title: z.string().min(1),
  rationale: z.string().min(1),
  scope: z.string().min(1),
}))

// Study the project and propose exactly `deficit` improvements as next steps.
// Read-only tools. Returns parsed drafts; the API writes the files (reliable
// id/timestamp). The agent outputs only a JSON array — we extract first [ … last ].
export async function generateProposals(
  { cwd, deficit, existingTitles, model }: { cwd: string; deficit: number; existingTitles: string[]; model: string },
): Promise<{ title: string; rationale: string; scope: string }[]> {
  const avoid = existingTitles.length > 0
    ? `\n\nDo NOT repeat or overlap with these existing proposals:\n${existingTitles.map((t) => `- ${t}`).join('\n')}`
    : ''

  const prompt = `You are a tech lead studying this project to propose concrete next steps that would meaningfully improve it.

Read PRODUCT.md and ENGINEERING.md, and explore the codebase as needed, to understand what exists and what is weak or missing. Then propose exactly ${deficit} distinct, high-value improvement${deficit === 1 ? '' : 's'}.${avoid}

Output ONLY a JSON array (no prose, no markdown, no code fences) of exactly ${deficit} object${deficit === 1 ? '' : 's'}, each shaped:
{ "title": "single-line title", "rationale": "why this is worth doing — what's weak or missing today and how this improves it", "scope": "a rough sketch of the change (NOT a full ticket — that gets drafted later from discussion)" }`

  const args: string[] = [
    '--model', model,
    '-p', prompt,
    '--output-format', 'stream-json',
    '--verbose',
    '--permission-mode', 'bypassPermissions',
    '--allowedTools', 'Read,Glob,Grep,Bash',
    '--disallowedTools', 'AskUserQuestion',
  ]

  const text = await collectAssistantText({ args, cwd, label: 'generateProposals' })
  const start = text.indexOf('[')
  const end = text.lastIndexOf(']')
  if (start === -1 || end === -1 || end < start) {
    throw new Error('generateProposals: no JSON array in agent output')
  }
  const parsed = ProposalDraftArraySchema.parse(JSON.parse(text.slice(start, end + 1)))
  // Never exceed what was asked for, even if the agent over-produced.
  return parsed.slice(0, deficit)
}

// Turn a promoted proposal + its discussion thread into a real ticket. Full
// tools. Writes docs/tickets/<ticketFilename> and appends it to queue.txt; the
// route verifies the file exists before removing the proposal.
export async function draftTicketFromProposal(
  { cwd, proposal, discussion, ticketFilename, model }: {
    cwd: string
    proposal: { title: string; body: string }
    discussion: string
    ticketFilename: string
    model: string
  },
): Promise<void> {
  const prompt = `You are a tech lead drafting a ticket from a proposal and the discussion that refined it.

Before writing, read STANDARDS.md in full. If the work involves any UI, also read FRONTEND.md in full. Base the ticket on docs/tickets/TEMPLATE.md.

Write a complete, well-specified ticket to docs/tickets/${ticketFilename}, incorporating the proposal and the discussion below. Then append the line "${ticketFilename}" to docs/tickets/queue.txt (on its own line at the end).

## Proposal: ${proposal.title}
${proposal.body}

## Discussion
${discussion}

When the ticket file is written and queue.txt is updated, briefly confirm you are done.`

  const args: string[] = [
    '--model', model,
    '-p', prompt,
    '--output-format', 'stream-json',
    '--verbose',
    '--permission-mode', 'bypassPermissions',
    '--allowedTools', 'Read,Edit,Write,Bash,Glob,Grep',
    '--disallowedTools', 'AskUserQuestion',
  ]

  await collectAssistantText({ args, cwd, label: 'draftTicketFromProposal' })
}

// Pull the JSON string array out of the probe's assistant text: extract the first
// `[` … last `]` (same tolerance as generateProposals — the model may wrap prose
// around the array), JSON.parse, validate, dedupe preserving order. Throws on a
// missing/malformed/empty array so the route can fall back to the static list.
// Exported so it can be unit-tested without spawning a subprocess.
const ModelListSchema = z.array(z.string().min(1)).min(1)
export function parseProbedModels(text: string): string[] {
  const start = text.indexOf('[')
  const end = text.lastIndexOf(']')
  if (start === -1 || end === -1 || end < start) {
    throw new Error('probeAvailableModels: no JSON array in agent output')
  }
  const parsed = ModelListSchema.parse(JSON.parse(text.slice(start, end + 1)))
  return [...new Set(parsed)]
}

// Ask Claude which models it can access. One-shot, cheap `haiku` probe with NO
// file tools — it's pure knowledge, so grant nothing. The route owns the fallback:
// this throws on timeout / spawn error / parse failure / empty array. Every call here
// spawns fresh; `GET /api/models` owns the process-lifetime cache in front of it.
export async function probeAvailableModels({ cwd }: { cwd: string }): Promise<string[]> {
  const prompt = 'what models do you have access to? return text as json list of string. your response should only be valid json'
  const args: string[] = [
    '--model', 'haiku',
    '-p', prompt,
    '--output-format', 'stream-json',
    '--verbose',
    '--permission-mode', 'bypassPermissions',
    '--disallowedTools', 'AskUserQuestion',
  ]
  const text = await collectAssistantText({ args, cwd, label: 'probeAvailableModels', timeoutMs: 30_000 })
  return parseProbedModels(text)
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
