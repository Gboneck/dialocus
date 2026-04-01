import { useState, useRef, useCallback } from 'react'
import { Layers, Loader2 } from 'lucide-react'

interface ComposerProps {
  onSend: (content: string) => void
  onStop?: () => void
  onCompress?: () => void
  disabled: boolean
  isStreaming?: boolean
  isCompressing?: boolean
  canCompress?: boolean
}

export function Composer({ onSend, onStop, onCompress, disabled, isStreaming, isCompressing, canCompress }: ComposerProps) {
  const [text, setText] = useState('')
  const textareaRef = useRef<HTMLTextAreaElement>(null)

  const handleSend = useCallback(() => {
    const content = text.trim()
    if (!content || disabled) return
    onSend(content)
    setText('')
  }, [text, disabled, onSend])

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault()
      handleSend()
    }
  }

  return (
    <div className="p-3 flex items-end gap-2">
      <textarea
        ref={textareaRef}
        value={text}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={handleKeyDown}
        placeholder="Type a message..."
        className="flex-1 bg-gray-700 border border-gray-600 rounded-lg px-3 py-2 text-sm text-white placeholder-gray-400 resize-none focus:outline-none focus:border-blue-500"
        rows={6}
      />
      <div className="flex flex-col gap-1 flex-shrink-0">
        {isStreaming && onStop && (
          <button
            onClick={onStop}
            className="bg-gray-600 hover:bg-gray-500 text-white rounded-full w-8 h-8 flex items-center justify-center"
            title="Stop response"
          >
            ■
          </button>
        )}
        {onCompress && (
          <button
            onClick={onCompress}
            disabled={!canCompress || isCompressing || isStreaming}
            className="text-gray-400 hover:text-white disabled:text-gray-600 disabled:cursor-not-allowed rounded w-8 h-8 flex items-center justify-center"
            title={isCompressing ? 'Compressing...' : 'Compress thread'}
          >
            {isCompressing ? <Loader2 className="w-4 h-4 animate-spin" /> : <Layers className="w-4 h-4" />}
          </button>
        )}
      </div>
    </div>
  )
}
