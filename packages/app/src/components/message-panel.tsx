import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useParams } from '@tanstack/react-router'
import { threadsApi, messagesApi, projectsApi } from '../api.js'
import { MessageFeed } from './message-feed.js'
import { Composer } from './composer.js'
import { EngineerModeToggle } from './engineer-mode-toggle.js'
import { useState } from 'react'

export function MessagePanel() {
  const params = useParams({ strict: false }) as { projectId: string; threadId: string }
  const queryClient = useQueryClient()
  const [isStreaming, setIsStreaming] = useState(false)
  const [streamingContent, setStreamingContent] = useState('')

  const { data: thread } = useQuery({
    queryKey: ['thread', params.threadId],
    queryFn: () => threadsApi.get(params.threadId),
    enabled: !!params.threadId,
  })

  const { data: project } = useQuery({
    queryKey: ['project', params.projectId],
    queryFn: () => projectsApi.get(params.projectId),
    enabled: !!params.projectId,
  })

  const { data: messages = [] } = useQuery({
    queryKey: ['messages', params.threadId],
    queryFn: () => messagesApi.list(params.threadId),
    enabled: !!params.threadId,
  })

  const handleSend = async (content: string, attachments?: Array<{ type: 'image'; path: string; mimeType: string }>) => {
    setIsStreaming(true)
    setStreamingContent('')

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

        for (const line of lines) {
          if (line.startsWith('data: ')) {
            const eventLine = lines[lines.indexOf(line) - 1]
            if (eventLine?.startsWith('event: assistant-chunk')) {
              try {
                const data = JSON.parse(line.slice(6))
                setStreamingContent((prev) => prev + data.content)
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

  return (
    <div className="flex flex-col h-full">
      {/* Thread header */}
      <div className="flex items-center justify-between px-4 py-3 border-b border-gray-700 bg-gray-800/50">
        <div className="flex items-center gap-3">
          <h2 className="text-lg font-semibold text-white">{thread?.title ?? 'Thread'}</h2>
          {thread?.engineerMode && (
            <span className="text-xs bg-amber-600/20 text-amber-400 px-2 py-0.5 rounded">
              Engineer Mode
            </span>
          )}
        </div>
        {thread && project && (
          <EngineerModeToggle
            thread={thread}
            hasWorkingDirectory={!!project.workingDirectory}
          />
        )}
      </div>

      {/* Messages */}
      <MessageFeed messages={messages} streamingContent={streamingContent} isStreaming={isStreaming} />

      {/* Composer */}
      <Composer onSend={handleSend} disabled={isStreaming} />
    </div>
  )
}
