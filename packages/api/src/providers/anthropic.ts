import { registerProvider } from './registry.js'
import type { ChatProvider, ChatRequest, CodeAgentRequest, StreamChunk } from './types.js'
import { spawnAgent } from '../agent-spawner.js'

function buildChatPrompt({ messages, systemPrompt }: ChatRequest): string {
  const parts: string[] = []

  if (systemPrompt) {
    parts.push(`System:\n${systemPrompt}`)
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
      workingDirectory: process.cwd(),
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
