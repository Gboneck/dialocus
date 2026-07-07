import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { useParams, useNavigate } from '@tanstack/react-router'
import type { Attachment } from '@dialocus/shared'
import { DEFAULT_MODEL, DEFAULT_EFFORT } from '@dialocus/shared'
import { threadsApi, proposalsApi, configApi } from '../api.js'
import { MessageFeed } from './message-feed.js'
import { Composer } from './composer.js'
import { ThreadModelControl } from './thread-model-control.js'
import { ThreadEffortControl } from './thread-effort-control.js'
import { useState, useCallback, useEffect } from 'react'
import { useThreadChat } from '../hooks/useThreadChat.js'
import { useTurnNotification } from '../hooks/use-turn-notification.js'
import { useGenerateNextSteps } from '../hooks/use-generate-next-steps.js'

export function MessagePanel() {
  const params = useParams({ strict: false }) as { projectId: string; threadId: string }
  const queryClient = useQueryClient()
  const navigate = useNavigate()

  const compressMutation = useMutation({
    mutationFn: () => threadsApi.compress(params.threadId),
    onSuccess: (newThread) => {
      queryClient.invalidateQueries({ queryKey: ['threads', params.projectId] })
      navigate({ to: '/projects/$projectId/threads/$threadId', params: { projectId: params.projectId, threadId: newThread.id } })
    },
    onError: (err) => {
      console.error('Compression failed:', err)
    },
  })
  const [streamingContent, setStreamingContent] = useState('')
  const [streamError, setStreamError] = useState<string | null>(null)
  const [toolActivity, setToolActivity] = useState<string | null>(null)

  const { data: thread } = useQuery({
    queryKey: ['thread', params.threadId],
    queryFn: () => threadsApi.get(params.threadId),
    enabled: !!params.threadId,
  })

  // Config supplies the global chat defaults a thread falls back to when it has
  // no own model/effort override.
  const { data: config } = useQuery({ queryKey: ['config'], queryFn: configApi.get })
  const effectiveModel = thread?.model ?? config?.chatModel ?? DEFAULT_MODEL
  const effectiveEffort = thread?.effort ?? config?.chatEffort ?? DEFAULT_EFFORT

  const messages = thread?.messages ?? []

  // When this thread discusses a Next Steps proposal, offer to draft a ticket
  // from the discussion. This is the single canonical Draft action.
  const { generate: generateNextSteps } = useGenerateNextSteps(params.projectId)
  const draftTicketMutation = useMutation({
    mutationFn: () => proposalsApi.draftTicket(params.projectId, thread!.proposalId!),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['ticketQueue', params.projectId] })
      queryClient.invalidateQueries({ queryKey: ['proposals', params.projectId] })
      queryClient.invalidateQueries({ queryKey: ['thread', params.threadId] })
      // Drafting removed a proposal → refill the freed slot (and announce it). This
      // runs as a follow-on call so the banner's "Drafted T-NNN" state appears as
      // soon as the ticket is written; the replacement step lands a few seconds later.
      generateNextSteps()
    },
  })

  const proposalBanner = thread?.proposalId ? (
    <div className="flex items-center justify-between gap-3 px-4 py-2 border-b border-gray-700/60 text-sm">
      <span className="text-gray-400">Discussing a proposal</span>
      <div className="flex items-center gap-3">
        {draftTicketMutation.isSuccess && (
          <span className="text-green-400">
            Drafted {draftTicketMutation.data.ticketFilename.match(/^T-\d+/)?.[0] ?? draftTicketMutation.data.ticketFilename}
          </span>
        )}
        {draftTicketMutation.isError && (
          <span className="text-red-400">{(draftTicketMutation.error as Error).message}</span>
        )}
        <button
          onClick={() => draftTicketMutation.mutate()}
          disabled={draftTicketMutation.isPending}
          className="px-3 py-1 text-sm border border-gray-600 text-gray-300 rounded hover:border-gray-400 hover:text-white disabled:opacity-50 transition-colors"
        >
          {draftTicketMutation.isPending ? 'Drafting…' : 'Draft ticket'}
        </button>
      </div>
    </div>
  ) : null

  const onChunk = useCallback((content: string) => {
    setStreamingContent((prev) => prev + content)
  }, [])

  const onToolActivity = useCallback((tool: string, _input: string, status: string) => {
    if (status === 'done') return
    const label = _input ? `${tool} ${_input}` : tool
    setToolActivity(label)
  }, [])

  const onAssistantMessage = useCallback(() => {
    queryClient.invalidateQueries({ queryKey: ['thread', params.threadId] })
  }, [queryClient, params.threadId])

  const { ensurePermission, notifyIfBackgrounded } = useTurnNotification()

  const onError = useCallback((error: string) => {
    setStreamError(error)
    notifyIfBackgrounded({
      title: 'Dialocus',
      body: `"${thread?.title ?? 'Thread'}" — finished with an error`,
      tag: params.threadId,
    })
  }, [notifyIfBackgrounded, thread?.title, params.threadId])

  const onDone = useCallback(() => {
    setStreamingContent('')
    setToolActivity(null)
    queryClient.invalidateQueries({ queryKey: ['thread', params.threadId] })
    notifyIfBackgrounded({
      title: 'Dialocus',
      body: `"${thread?.title ?? 'Thread'}" — response ready`,
      tag: params.threadId,
    })
  }, [queryClient, params.threadId, notifyIfBackgrounded, thread?.title])

  const { sendMessage, stopTurn, status: chatStatus } = useThreadChat(params.threadId, {
    onChunk,
    onToolActivity,
    onAssistantMessage,
    onError,
    onDone,
  })

  const isStreaming = chatStatus === 'streaming'

  // Reset streaming-related state when switching threads
  useEffect(() => {
    setStreamingContent('')
    setStreamError(null)
    setToolActivity(null)
  }, [params.threadId])

  const handleStop = () => {
    stopTurn()
    setStreamingContent('')
    setToolActivity(null)
    queryClient.invalidateQueries({ queryKey: ['thread', params.threadId] })
  }

  const handleSend = (content: string, attachments: Attachment[]) => {
    // This is a genuine user gesture — request notification permission once.
    ensurePermission()
    setStreamingContent('')
    setStreamError(null)
    setToolActivity(null)

    // Optimistic user message
    queryClient.setQueryData(
      ['thread', params.threadId],
      (old: any) => old ? {
        ...old,
        messages: [...(old.messages ?? []), {
          role: 'user',
          content,
          ...(attachments.length > 0 ? { attachments } : {}),
          timestamp: new Date().toISOString(),
        }],
      } : old,
    )

    sendMessage(params.threadId, content, attachments)
  }

  const isEmpty = messages.length === 0 && !isStreaming

  // Mode indicator
  const modeIndicator = thread ? (
    <div className="absolute top-3 right-3 z-10 flex items-center gap-2">
      <ThreadModelControl threadId={params.threadId} effectiveModel={effectiveModel} />
      <ThreadEffortControl threadId={params.threadId} effectiveEffort={effectiveEffort} />
      <StatusDot status={chatStatus} />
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
            <Composer threadId={params.threadId} onSend={handleSend} onStop={handleStop} disabled={isStreaming} isStreaming={isStreaming} />
          </div>
        </div>
      </div>
    )
  }

  return (
    <div className="relative flex flex-col h-full">
      {modeIndicator}
      {proposalBanner}
      <div className="flex-1 overflow-y-auto">
        <div className="max-w-3xl mx-auto h-full flex flex-col">
          <MessageFeed messages={messages} streamingContent={streamingContent} isStreaming={isStreaming} streamError={streamError} toolActivity={toolActivity} />
        </div>
      </div>
      <div className="max-w-3xl mx-auto w-full">
        <Composer
          threadId={params.threadId}
          onSend={handleSend}
          onStop={handleStop}
          onCompress={() => compressMutation.mutate()}
          disabled={isStreaming}
          isStreaming={isStreaming}
          isCompressing={compressMutation.isPending}
          canCompress={messages.length > 5 && !isStreaming}
        />
      </div>
    </div>
  )
}

function StatusDot({ status }: { status: 'idle' | 'streaming' }) {
  const color = status === 'streaming' ? 'bg-yellow-400' : 'bg-green-400'
  const label = status === 'streaming' ? 'Streaming...' : 'Ready'

  return (
    <span className="relative flex h-2 w-2" title={label}>
      {status === 'streaming' && (
        <span className={`animate-ping absolute inline-flex h-full w-full rounded-full ${color} opacity-75`} />
      )}
      <span className={`relative inline-flex rounded-full h-2 w-2 ${color}`} />
    </span>
  )
}
