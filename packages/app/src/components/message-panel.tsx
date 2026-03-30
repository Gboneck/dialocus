import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useParams } from '@tanstack/react-router'
import { threadsApi } from '../api.js'
import { MessageFeed } from './message-feed.js'
import { Composer } from './composer.js'
import { useState, useCallback } from 'react'
import { useThreadSocket } from '../hooks/useThreadSocket.js'
import type { SocketStatus } from '../hooks/useThreadSocket.js'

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

  const onChunk = useCallback((content: string) => {
    setStreamingContent((prev) => prev + content)
  }, [])

  const onToolActivity = useCallback((tool: string, _input: string, status: string) => {
    if (status === 'done') {
      setToolActivity(null)
    } else {
      const label = _input ? `${tool} ${_input}` : tool
      setToolActivity(label)
    }
  }, [])

  const onAssistantMessage = useCallback(() => {
    queryClient.invalidateQueries({ queryKey: ['thread', params.threadId] })
  }, [queryClient, params.threadId])

  const onError = useCallback((error: string) => {
    setStreamError(error)
  }, [])

  const onDone = useCallback(() => {
    setIsStreaming(false)
    setStreamingContent('')
    setToolActivity(null)
    queryClient.invalidateQueries({ queryKey: ['thread', params.threadId] })
  }, [queryClient, params.threadId])

  const onUserMessage = useCallback(() => {
    // User message confirmed stored — refresh to show it
    queryClient.invalidateQueries({ queryKey: ['thread', params.threadId] })
  }, [queryClient, params.threadId])

  const { send, status: socketStatus } = useThreadSocket(params.threadId, {
    onChunk,
    onToolActivity,
    onAssistantMessage,
    onError,
    onDone,
    onUserMessage,
  })

  const handleSend = (content: string) => {
    setIsStreaming(true)
    setStreamingContent('')
    setStreamError(null)
    setToolActivity(null)

    // Optimistic user message
    queryClient.setQueryData(
      ['thread', params.threadId],
      (old: any) => old ? {
        ...old,
        messages: [...(old.messages ?? []), { role: 'user', content, timestamp: new Date().toISOString() }],
      } : old,
    )

    send(content)
  }

  const isEmpty = messages.length === 0 && !isStreaming

  // Mode indicator
  const modeIndicator = thread ? (
    <div className="absolute top-3 right-3 z-10 flex items-center gap-2">
      <ConnectionDot status={socketStatus} />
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
            <Composer onSend={handleSend} disabled={isStreaming || socketStatus === 'disconnected'} />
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
        <Composer onSend={handleSend} disabled={isStreaming || socketStatus === 'disconnected'} />
      </div>
    </div>
  )
}

function ConnectionDot({ status }: { status: SocketStatus }) {
  const color =
    status === 'connected' ? 'bg-green-400' :
    status === 'reconnecting' || status === 'connecting' ? 'bg-yellow-400' :
    'bg-red-400'

  const label =
    status === 'connected' ? 'Connected' :
    status === 'reconnecting' ? 'Reconnecting...' :
    status === 'connecting' ? 'Connecting...' :
    'Disconnected'

  return (
    <span className="relative flex h-2 w-2" title={label}>
      {(status === 'reconnecting' || status === 'connecting') && (
        <span className={`animate-ping absolute inline-flex h-full w-full rounded-full ${color} opacity-75`} />
      )}
      <span className={`relative inline-flex rounded-full h-2 w-2 ${color}`} />
    </span>
  )
}
