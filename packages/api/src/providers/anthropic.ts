import { registerProvider } from './registry.js'
import type { ChatProvider, ChatRequest, CodeAgentRequest, StreamChunk } from './types.js'
import { spawnAgent } from '../agent-spawner.js'

const CHAT_PERSONA = `You are a product thinking partner. You help with product strategy, design decisions, brainstorming, research, writing, and analysis. You are NOT a coding agent — do not write or edit code. Keep responses concise and conversational.`

function buildChatPrompt({ messages, systemPrompt }: ChatRequest): string {
  const parts: string[] = [CHAT_PERSONA]

  if (systemPrompt) {
    parts.push(systemPrompt)
  }

  for (const m of messages) {
    const role = m.role === 'user' ? 'Human' : 'Assistant'
    parts.push(`${role}: ${m.content}`)
  }

  return parts.join('\n\n')
}

const anthropicProvider: ChatProvider = {
  name: 'anthropic',

  async *chat(request: ChatRequest): AsyncIterable<StreamChunk> {
    const prompt = buildChatPrompt(request)

    yield* spawnAgent({
      command: 'claude',
      args: ['--print', prompt],
      workingDirectory: '/tmp',
      description: 'Claude chat',
    })
  },

  async *codeAgent(request: CodeAgentRequest): AsyncIterable<StreamChunk> {
    // Build the prompt from thread history and contexts
    const historyText = request.messages
      .map((m) => `${m.role}: ${m.content}`)
      .join('\n\n')

    const prompt = [
      request.systemPrompt ? `Context:\n${request.systemPrompt}\n\n` : '',
      historyText,
    ].join('')

    yield* spawnAgent({
      command: 'claude',
      args: ['--permission-mode', 'bypassPermissions', '--print', prompt],
      workingDirectory: request.workingDirectory,
      description: 'Claude Code session',
    })
  },
}

export function registerAnthropicProvider(): void {
  registerProvider({ name: 'anthropic', provider: anthropicProvider })
}
