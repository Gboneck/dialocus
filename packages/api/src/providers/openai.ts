import OpenAI from 'openai'
import { registerProvider } from './registry.js'
import type { ChatProvider, ChatRequest, CodeAgentRequest, StreamChunk } from './types.js'
import { spawnAgent } from '../agent-spawner.js'

function getClient(): OpenAI {
  return new OpenAI()
}

const openaiProvider: ChatProvider = {
  name: 'openai',

  async *chat(request: ChatRequest): AsyncIterable<StreamChunk> {
    const client = getClient()
    const messages: Array<{ role: 'system' | 'user' | 'assistant'; content: string }> = []

    if (request.systemPrompt) {
      messages.push({ role: 'system', content: request.systemPrompt })
    }

    for (const m of request.messages) {
      messages.push({ role: m.role, content: m.content })
    }

    try {
      const stream = await client.chat.completions.create({
        model: process.env.OPENAI_MODEL ?? 'gpt-4o',
        messages,
        stream: true,
      })

      for await (const chunk of stream) {
        const delta = chunk.choices[0]?.delta?.content
        if (delta) {
          yield { type: 'text', content: delta }
        }
      }

      yield { type: 'done', content: '' }
    } catch (err) {
      yield { type: 'error', content: (err as Error).message }
    }
  },

  async *codeAgent(request: CodeAgentRequest): AsyncIterable<StreamChunk> {
    const historyText = request.messages
      .map((m) => `${m.role}: ${m.content}`)
      .join('\n\n')

    const prompt = [
      request.systemPrompt ? `Context:\n${request.systemPrompt}\n\n` : '',
      historyText,
    ].join('')

    yield* spawnAgent({
      command: 'codex',
      args: ['exec', '--full-auto', prompt],
      workingDirectory: request.workingDirectory,
      description: 'Codex session',
    })
  },
}

export function registerOpenAIProvider(): void {
  registerProvider({ name: 'openai', provider: openaiProvider })
}
