import type { Message } from '@dialocus/shared'
import { getDb } from './db.js'
import { getActiveProvider } from './providers/registry.js'

const COMPRESSION_THRESHOLD = parseInt(process.env.COMPRESSION_THRESHOLD ?? '20', 10)
const RECENT_MESSAGES_KEEP = 6

/**
 * After a message is sent, check if the thread's message count exceeds
 * the threshold. If so, compress older messages into a summary and store
 * it on the thread's compressedMemory field.
 * Runs async (non-blocking).
 */
export async function maybeCompressMemory({ threadId }: { threadId: string }): Promise<void> {
  try {
    const messages = await getDb()
      .collection('messages')
      .find({ threadId })
      .sort({ createdAt: 1 })
      .toArray() as unknown as Message[]

    if (messages.length < COMPRESSION_THRESHOLD) return

    const thread = await getDb().collection('threads').findOne({ id: threadId })
    if (!thread) return

    const olderMessages = messages.slice(0, messages.length - RECENT_MESSAGES_KEEP)
    const existingSummary = thread.compressedMemory ?? ''

    const summaryPrompt = [
      existingSummary ? `Previous summary:\n${existingSummary}\n\n` : '',
      'Summarize the following conversation into a concise summary that preserves key information, decisions, and context. Be thorough but brief:\n\n',
      olderMessages.map((m) => `${m.role}: ${m.content}`).join('\n'),
    ].join('')

    const provider = getActiveProvider()
    let summary = ''

    for await (const chunk of provider.chat({
      messages: [{
        id: 'compression',
        threadId,
        role: 'user',
        content: summaryPrompt,
        attachments: [],
        createdAt: new Date().toISOString(),
      }],
      systemPrompt: 'You are a conversation summarizer. Output only the summary, no preamble.',
    })) {
      if (chunk.type === 'text') summary += chunk.content
    }

    if (summary) {
      await getDb().collection('threads').updateOne(
        { id: threadId },
        { $set: { compressedMemory: summary, updatedAt: new Date().toISOString() } },
      )
    }
  } catch (err) {
    console.error('Memory compression failed:', err)
  }
}

/**
 * Build the prompt messages including compressed memory and recent messages.
 */
export function buildPromptMessages({ messages, compressedMemory }: {
  messages: Message[]
  compressedMemory: string | null
}): Message[] {
  if (!compressedMemory || messages.length < COMPRESSION_THRESHOLD) {
    return messages
  }

  const recentMessages = messages.slice(-RECENT_MESSAGES_KEEP)

  const summaryMessage: Message = {
    id: 'memory-summary',
    threadId: messages[0]?.threadId ?? '',
    role: 'assistant',
    content: `[Previous conversation summary]\n${compressedMemory}`,
    attachments: [],
    createdAt: recentMessages[0]?.createdAt ?? new Date().toISOString(),
  }

  return [summaryMessage, ...recentMessages]
}
