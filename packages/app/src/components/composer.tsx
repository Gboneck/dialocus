import { useState, useRef, useCallback } from 'react'
import { useAppStore } from '../store.js'

interface ComposerProps {
  onSend: (content: string, attachments?: Array<{ type: 'image'; path: string; mimeType: string }>) => void
  disabled: boolean
}

export function Composer({ onSend, disabled }: ComposerProps) {
  const [text, setText] = useState('')
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const pendingScreenshots = useAppStore((s) => s.pendingScreenshots)
  const removeScreenshot = useAppStore((s) => s.removeScreenshot)
  const clearScreenshots = useAppStore((s) => s.clearScreenshots)

  const handleSend = useCallback(() => {
    const content = text.trim()
    if (!content || disabled) return

    const attachments = pendingScreenshots.map((s) => ({
      type: 'image' as const,
      path: s.path,
      mimeType: s.mimeType,
    }))

    onSend(content, attachments.length > 0 ? attachments : undefined)
    setText('')
    clearScreenshots()
  }, [text, disabled, pendingScreenshots, onSend, clearScreenshots])

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault()
      handleSend()
    }
  }

  return (
    <div className="border-t border-gray-700 bg-gray-800/50">
      {/* Screenshot previews */}
      {pendingScreenshots.length > 0 && (
        <div className="flex gap-2 px-4 pt-3 overflow-x-auto">
          {pendingScreenshots.map((ss) => (
            <div key={ss.path} className="relative group flex-shrink-0">
              <div className="w-16 h-16 bg-gray-700 rounded border border-gray-600 flex items-center justify-center text-xs text-gray-400 overflow-hidden">
                <span className="truncate px-1">{ss.path.split('/').pop()}</span>
              </div>
              <button
                onClick={() => removeScreenshot(ss.path)}
                className="absolute -top-1 -right-1 w-4 h-4 bg-red-500 text-white rounded-full text-xs flex items-center justify-center opacity-0 group-hover:opacity-100"
              >
                ✕
              </button>
            </div>
          ))}
        </div>
      )}

      <div className="flex items-end gap-2 p-3">
        <textarea
          ref={textareaRef}
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={handleKeyDown}
          placeholder="Type a message... (Enter to send, Shift+Enter for newline)"
          className="flex-1 bg-gray-700 border border-gray-600 rounded-lg px-3 py-2 text-sm text-white placeholder-gray-400 resize-none focus:outline-none focus:border-blue-500 min-h-[40px] max-h-[200px]"
          rows={1}
          disabled={disabled}
          onInput={(e) => {
            const target = e.target as HTMLTextAreaElement
            target.style.height = 'auto'
            target.style.height = `${Math.min(target.scrollHeight, 200)}px`
          }}
        />
        <button
          onClick={handleSend}
          disabled={disabled || !text.trim()}
          className="px-4 py-2 bg-blue-600 text-white rounded-lg text-sm font-medium hover:bg-blue-500 disabled:opacity-50 disabled:cursor-not-allowed"
        >
          Send
        </button>
      </div>
    </div>
  )
}
