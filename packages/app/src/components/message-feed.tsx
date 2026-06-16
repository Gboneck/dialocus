import { useEffect, useRef } from 'react'
import ReactMarkdown from 'react-markdown'
import type { Message } from '@dialocus/shared'

interface MessageFeedProps {
  messages: Message[]
  streamingContent: string
  isStreaming: boolean
  streamError: string | null
  toolActivity: string | null
}

export function MessageFeed({ messages, streamingContent, isStreaming, streamError, toolActivity }: MessageFeedProps) {
  const bottomRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' })
  }, [messages, streamingContent])

  // Extra top padding on mobile clears the absolute mode indicator, which on a full-width
  // feed (no desktop side gutter) would otherwise overlap a right-aligned first message.
  return (
    <div className="flex-1 overflow-y-auto px-4 pt-12 pb-4 md:py-4 space-y-4">
      {messages
        .filter((m) => m.role === 'user' || m.content)
        .map((message, i) => (
          <MessageBubble key={i} message={message} />
        ))}

      {isStreaming && streamingContent && (
        <div className="flex gap-3">
          <div className="w-8 h-8 rounded-full bg-purple-600 flex items-center justify-center text-xs font-bold flex-shrink-0">
            AI
          </div>
          <div className="flex-1 bg-gray-800 rounded-lg px-4 py-3 text-sm">
            <div className="prose prose-invert prose-sm max-w-none">
              <ReactMarkdown>{streamingContent}</ReactMarkdown>
            </div>
            <span className="inline-block w-2 h-4 bg-gray-400 animate-pulse ml-1" />
          </div>
        </div>
      )}

      {isStreaming && !streamingContent && !streamError && (
        <div className="flex gap-3">
          <div className="w-8 h-8 rounded-full bg-purple-600 flex items-center justify-center text-xs font-bold flex-shrink-0">
            AI
          </div>
          <div className="bg-gray-800 rounded-lg px-4 py-3 text-sm text-gray-400">
            {toolActivity ?? 'Thinking...'}
          </div>
        </div>
      )}

      {isStreaming && streamingContent && toolActivity && (
        <div className="text-xs text-gray-500 pl-11">{toolActivity}</div>
      )}

      {streamError && (
        <div className="flex gap-3">
          <div className="w-8 h-8 rounded-full bg-red-600 flex items-center justify-center text-xs font-bold flex-shrink-0">
            !
          </div>
          <div className="flex-1 bg-red-900/40 border border-red-700 rounded-lg px-4 py-3 text-sm text-red-200">
            {streamError}
          </div>
        </div>
      )}

      <div ref={bottomRef} />
    </div>
  )
}

function MessageBubble({ message }: { message: Message }) {
  const isUser = message.role === 'user'

  return (
    <div className={`flex gap-3 ${isUser ? 'flex-row-reverse' : ''}`}>
      <div
        className={`w-8 h-8 rounded-full flex items-center justify-center text-xs font-bold flex-shrink-0 ${
          isUser ? 'bg-blue-600' : 'bg-purple-600'
        }`}
      >
        {isUser ? 'U' : 'AI'}
      </div>
      <div
        className={`max-w-[85%] sm:max-w-[75%] rounded-lg px-4 py-3 text-sm ${
          isUser ? 'bg-blue-600' : 'bg-gray-800'
        }`}
      >
        {isUser ? (
          <p className="whitespace-pre-wrap">{message.content}</p>
        ) : (
          <div className="prose prose-invert prose-sm max-w-none">
            <ReactMarkdown>{message.content}</ReactMarkdown>
          </div>
        )}
        {message.attachments && message.attachments.length > 0 && (
          <div className="mt-2 space-y-0.5">
            {message.attachments.map((a, i) => (
              <div key={i} className="text-xs opacity-80">📎 {a.filename}</div>
            ))}
          </div>
        )}
      </div>
    </div>
  )
}
