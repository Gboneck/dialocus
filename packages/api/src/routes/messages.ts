import type { FastifyInstance } from 'fastify'
import { v4 as uuid } from 'uuid'
import { SendMessageSchema } from '@dialocus/shared'
import type { Message } from '@dialocus/shared'
import { getDb } from '../db.js'
import { getActiveProvider } from '../providers/registry.js'
import { resolveContexts } from '../context-resolver.js'
import { getGlobalSystemPrompt } from './system-prompt.js'
import { buildPromptMessages, maybeCompressMemory } from '../memory-compressor.js'

function col() {
  return getDb().collection('messages')
}

export function registerMessageRoutes({ app }: { app: FastifyInstance }): void {
  app.get('/api/threads/:threadId/messages', async (req) => {
    const { threadId } = req.params as { threadId: string }
    const messages = await col().find({ threadId }).sort({ createdAt: 1 }).toArray()
    return messages.map(({ _id, ...m }) => m)
  })

  app.delete('/api/threads/:threadId/messages', async (req) => {
    const { threadId } = req.params as { threadId: string }
    const result = await col().deleteMany({ threadId })
    return { deleted: result.deletedCount }
  })

  // Send message + get AI response (SSE streaming)
  app.post('/api/threads/:threadId/messages', async (req, reply) => {
    const { threadId } = req.params as { threadId: string }
    const input = SendMessageSchema.parse(req.body)

    const thread = await getDb().collection('threads').findOne({ id: threadId })
    if (!thread) return reply.code(404).send({ error: 'Thread not found' })

    // Store user message
    const userMessage = {
      id: uuid(),
      threadId,
      role: 'user' as const,
      content: input.content,
      attachments: input.attachments ?? [],
      createdAt: new Date().toISOString(),
    }
    await col().insertOne(userMessage)

    // Resolve contexts: global system prompt first, then thread contexts
    const [globalPrompt, threadContexts] = await Promise.all([
      getGlobalSystemPrompt(),
      resolveContexts({
        projectId: thread.projectId,
        threadContextIds: thread.contextIds ?? [],
      }),
    ])
    const systemPrompt = [globalPrompt, threadContexts].filter(Boolean).join('\n\n')

    // Get all messages for this thread
    const allMessages = await col().find({ threadId }).sort({ createdAt: 1 }).toArray()
    const typedMessages = allMessages.map(({ _id, ...m }) => m) as unknown as Message[]

    // Build prompt with memory compression
    const promptMessages = buildPromptMessages({
      messages: typedMessages,
      compressedMemory: thread.compressedMemory ?? null,
    })

    // Set up SSE streaming
    reply.raw.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
      Connection: 'keep-alive',
    })

    // Send user message event
    reply.raw.write(`event: user-message\ndata: ${JSON.stringify(userMessage)}\n\n`)

    const assistantId = uuid()
    let fullContent = ''

    try {
      const provider = getActiveProvider()

      // Route based on engineer mode
      const stream = thread.engineerMode
        ? provider.codeAgent({
            messages: promptMessages,
            systemPrompt,
            workingDirectory: (await getDb().collection('projects').findOne({ id: thread.projectId }))?.workingDirectory ?? '',
          })
        : provider.chat({ messages: promptMessages, systemPrompt })

      for await (const chunk of stream) {
        if (chunk.type === 'text') {
          fullContent += chunk.content
          reply.raw.write(`event: assistant-chunk\ndata: ${JSON.stringify({ content: chunk.content })}\n\n`)
        } else if (chunk.type === 'error') {
          reply.raw.write(`event: error\ndata: ${JSON.stringify({ error: chunk.content })}\n\n`)
        }
      }
    } catch (err) {
      reply.raw.write(`event: error\ndata: ${JSON.stringify({ error: (err as Error).message })}\n\n`)
    }

    // Only store assistant message if there's actual content
    if (fullContent) {
      const assistantMessage = {
        id: assistantId,
        threadId,
        role: 'assistant' as const,
        content: fullContent,
        attachments: [],
        createdAt: new Date().toISOString(),
      }
      await col().insertOne(assistantMessage)
      reply.raw.write(`event: assistant-message\ndata: ${JSON.stringify(assistantMessage)}\n\n`)
    }
    reply.raw.write(`event: done\ndata: {}\n\n`)
    reply.raw.end()

    // Async memory compression (non-blocking)
    maybeCompressMemory({ threadId }).catch((err) => {
      console.error('Memory compression error:', err)
    })
  })
}
