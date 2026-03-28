import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useParams } from '@tanstack/react-router'
import { messagesApi } from '../api.js'
import { MessageFeed } from './message-feed.js'
import { Composer } from './composer.js'
import { useState } from 'react'
import type { Message } from '@dialocus/shared'

export function MessagePanel() {
  const params = useParams({ strict: false }) as { projectId: string; threadId: string }
  const queryClient = useQueryClient()
  const [isStreaming, setIsStreaming] = useState(false)
  const [streamingContent, setStreamingContent] = useState('')
  const [streamError, setStreamError] = useState<string | null>(null)

  const { data: messages = [] } = useQuery({
    queryKey: ['messages', params.threadId],
    queryFn: () => messagesApi.list(params.threadId),
    enabled: !!params.threadId,
  })

  const handleSend = async (content: string, attachments?: Array<{ type: 'image'; path: string; mimeType: string }>) => {
    setIsStreaming(true)
    setStreamingContent('')
    setStreamError(null)

    // Optimistic user message — appears instantly before the server responds
    const optimisticMessage: Message = {
      id: crypto.randomUUID(),
      threadId: params.threadId,
      role: 'user',
      content,
      attachments: [],
      createdAt: new Date().toISOString(),
    }
    queryClient.setQueryData<Message[]>(
      ['messages', params.threadId],
      (old) => [...(old ?? []), optimisticMessage],
    )

    try {
      const response = await messagesApi.send(params.threadId, {
        content,
        attachments: attachments && attachments.length > 0 ? attachments : undefined,
      })

      const reader = response.body?.getReader()
      const decoder = new TextDecoder()

      if (!reader) return

      let buffer = ''
      while (true) {
        const { done, value } = await reader.read()
        if (done) break

        buffer += decoder.decode(value, { stream: true })
        const lines = buffer.split('\n')
        buffer = lines.pop() ?? ''

        for (let i = 0; i < lines.length; i++) {
          const line = lines[i]
          if (line.startsWith('data: ')) {
            const eventLine = lines[i - 1]
            if (eventLine?.startsWith('event: assistant-chunk')) {
              try {
                const data = JSON.parse(line.slice(6))
                setStreamingContent((prev) => prev + data.content)
              } catch { /* ignore */ }
            } else if (eventLine?.startsWith('event: error')) {
              try {
                const data = JSON.parse(line.slice(6))
                setStreamError(data.error ?? 'Unknown error')
              } catch { /* ignore */ }
            }
          }
        }
      }

      // Refresh messages after stream completes
      queryClient.invalidateQueries({ queryKey: ['messages', params.threadId] })
    } finally {
      setIsStreaming(false)
      setStreamingContent('')
    }
  }

  const isEmpty = messages.length === 0 && !isStreaming

  if (isEmpty) {
    return (
      <div className="flex flex-col items-center justify-center h-full">
        <div className="w-full max-w-3xl">
          <Composer onSend={handleSend} disabled={isStreaming} />
        </div>
      </div>
    )
  }

  return (
    <div className="flex flex-col h-full">
      <div className="flex-1 overflow-y-auto">
        <div className="max-w-3xl mx-auto h-full flex flex-col">
          <MessageFeed messages={messages} streamingContent={streamingContent} isStreaming={isStreaming} streamError={streamError} />
        </div>
      </div>
      <div className="max-w-3xl mx-auto w-full">
        <Composer onSend={handleSend} disabled={isStreaming} />
      </div>
    </div>
  )
}
