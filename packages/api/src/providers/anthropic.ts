import Anthropic from '@anthropic-ai/sdk'
import { registerProvider } from './registry.js'
import type { ChatProvider, ChatRequest, CodeAgentRequest, StreamChunk } from './types.js'
import { spawnAgent } from '../agent-spawner.js'

function getClient(): Anthropic {
  if (process.env.ANTHROPIC_AUTH_TOKEN) {
    return new Anthropic({ authToken: process.env.ANTHROPIC_AUTH_TOKEN })
  }
  return new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY })
}

const anthropicProvider: ChatProvider = {
  name: 'anthropic',

  async *chat(request: ChatRequest): AsyncIterable<StreamChunk> {
    const client = getClient()
    const messages = request.messages.map((m) => ({
      role: m.role as 'user' | 'assistant',
      content: m.content,
    }))

    try {
      const stream = client.messages.stream({
        model: process.env.ANTHROPIC_MODEL ?? 'claude-sonnet-4-20250514',
        max_tokens: 4096,
        system: request.systemPrompt ?? '',
        messages,
      })

      for await (const event of stream) {
        if (event.type === 'content_block_delta' && event.delta.type === 'text_delta') {
          yield { type: 'text', content: event.delta.text }
        }
      }

      yield { type: 'done', content: '' }
    } catch (err) {
      yield { type: 'error', content: (err as Error).message }
    }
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
