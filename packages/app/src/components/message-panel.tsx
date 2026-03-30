import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useParams } from '@tanstack/react-router'
import { threadsApi, chatApi } from '../api.js'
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
  const [toolActivity, setToolActivity] = useState<string | null>(null)

  const { data: thread } = useQuery({
    queryKey: ['thread', params.threadId],
    queryFn: () => threadsApi.get(params.threadId),
    enabled: !!params.threadId,
  })

  const messages = thread?.messages ?? []

  const handleSend = async (content: string) => {
    setIsStreaming(true)
    setStreamingContent('')
    setStreamError(null)
    setToolActivity(null)

    // Optimistic user message
    const optimisticMessage: Message = {
      role: 'user',
      content,
      timestamp: new Date().toISOString(),
    }
    queryClient.setQueryData(
      ['thread', params.threadId],
      (old: any) => old ? { ...old, messages: [...(old.messages ?? []), optimisticMessage] } : old,
    )

    try {
      const response = await chatApi.send(params.threadId, { content })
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
            } else if (eventLine?.startsWith('event: tool-activity')) {
              try {
                const data = JSON.parse(line.slice(6))
                if (data.status === 'done') {
                  setToolActivity(null)
                } else {
                  const label = data.input ? `${data.tool} ${data.input}` : data.tool
                  setToolActivity(label)
                }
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

      // Refresh thread after stream completes to get stored messages
      queryClient.invalidateQueries({ queryKey: ['thread', params.threadId] })
    } finally {
      setIsStreaming(false)
      setStreamingContent('')
      setToolActivity(null)
    }
  }

  const isEmpty = messages.length === 0 && !isStreaming

  // Mode indicator
  const modeIndicator = thread ? (
    <div className="absolute top-3 right-3 z-10">
      <span
        className={`text-xs px-2 py-1 rounded ${
          thread.mode === 'tech-lead'
            ? 'bg-green-500/20 text-green-400'
            : 'bg-purple-500/20 text-purple-400'
        }`}
      >
        {thread.mode === 'tech-lead' ? 'Tech Lead' : 'Product Design'}
      </span>
    </div>
  ) : null

  if (isEmpty) {
    return (
      <div className="relative flex flex-col h-full">
        {modeIndicator}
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
      {modeIndicator}
      <div className="flex-1 overflow-y-auto">
        <div className="max-w-3xl mx-auto h-full flex flex-col">
          <MessageFeed messages={messages} streamingContent={streamingContent} isStreaming={isStreaming} streamError={streamError} toolActivity={toolActivity} />
        </div>
      </div>
      <div className="max-w-3xl mx-auto w-full">
        <Composer onSend={handleSend} disabled={isStreaming} />
      </div>
    </div>
  )
}
