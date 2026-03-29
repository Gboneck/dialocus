import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useParams } from '@tanstack/react-router'
import { messagesApi } from '../api.js'
import { MessageFeed } from './message-feed.js'
import { Composer } from './composer.js'
import { ThreadSettings } from './thread-settings.js'
import { useState } from 'react'
import type { Message } from '@dialocus/shared'

export function MessagePanel() {
  const params = useParams({ strict: false }) as { projectId: string; threadId: string }
  const queryClient = useQueryClient()
  const [isStreaming, setIsStreaming] = useState(false)
  const [streamingContent, setStreamingContent] = useState('')
  const [streamError, setStreamError] = useState<string | null>(null)
  const [showSettings, setShowSettings] = useState(false)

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

  // Gear icon button
  const gearButton = (
    <div className="absolute top-3 right-3 z-10">
      <button
        onClick={() => setShowSettings(!showSettings)}
        className={`p-1.5 rounded transition-colors ${
          showSettings
            ? 'text-white bg-gray-700'
            : 'text-gray-500 hover:text-gray-300'
        }`}
        title="Thread settings"
      >
        <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
          <path d="M6.86 1.45a1.14 1.14 0 0 1 2.28 0l.1.66a.86.86 0 0 0 1.28.56l.56-.36a1.14 1.14 0 0 1 1.62 1.14l-.16.66a.86.86 0 0 0 .84 1.04h.68a1.14 1.14 0 0 1 .8 1.96l-.52.42a.86.86 0 0 0 0 1.34l.52.42a1.14 1.14 0 0 1-.8 1.96h-.68a.86.86 0 0 0-.84 1.04l.16.66a1.14 1.14 0 0 1-1.62 1.14l-.56-.36a.86.86 0 0 0-1.28.56l-.1.66a1.14 1.14 0 0 1-2.28 0l-.1-.66a.86.86 0 0 0-1.28-.56l-.56.36a1.14 1.14 0 0 1-1.62-1.14l.16-.66a.86.86 0 0 0-.84-1.04H2.06a1.14 1.14 0 0 1-.8-1.96l.52-.42a.86.86 0 0 0 0-1.34l-.52-.42a1.14 1.14 0 0 1 .8-1.96h.56a.86.86 0 0 0 .84-1.04l-.16-.66A1.14 1.14 0 0 1 4.92 2.3l.56.36a.86.86 0 0 0 1.28-.56l.1-.66Z" />
          <circle cx="8" cy="8" r="2.5" />
        </svg>
      </button>
    </div>
  )

  if (isEmpty) {
    return (
      <div className="relative flex flex-col h-full">
        {gearButton}
        {showSettings && (
          <ThreadSettings
            threadId={params.threadId}
            projectId={params.projectId}
            onClose={() => setShowSettings(false)}
          />
        )}
        <div className="flex flex-col items-center justify-center flex-1">
          <div className="w-full max-w-3xl">
            <Composer onSend={handleSend} disabled={isStreaming} />
          </div>
        </div>
      </div>
    )
  }

  return (
    <div className="relative flex flex-col h-full">
      {gearButton}
      {showSettings && (
        <ThreadSettings
          threadId={params.threadId}
          projectId={params.projectId}
          onClose={() => setShowSettings(false)}
        />
      )}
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
