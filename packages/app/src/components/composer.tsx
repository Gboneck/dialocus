import { useState, useRef, useCallback } from 'react'
import { Layers, Loader2, Mic, Paperclip, Send, Square, X } from 'lucide-react'
import type { Attachment } from '@dialocus/shared'
import { chatApi } from '../api.js'
import { useIsDesktopWidth } from '../hooks/use-desktop-width.js'
import { useVoiceRecorder } from '../hooks/use-voice-recorder.js'
import { shouldSubmitOnEnter } from './composer-keys.js'

function shortId(): string {
  return Math.random().toString(36).slice(2, 9)
}

const ACCEPTED_MIME_TYPES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp', 'application/pdf']
const ACCEPT_ATTR = 'image/*,.pdf'

// Composer action buttons are responsive: on mobile they're tall, equal-width thumb
// targets in a row (icon stacked over a text label); on `md`+ they collapse to the
// original compact 32px icon-only column. These shared class strings keep all five
// buttons (Send, Stop, Dictate, Attach, Compress) consistent across both layouts.
const BUTTON_BASE =
  'flex-1 md:flex-none h-14 md:w-8 md:h-8 flex flex-col items-center justify-center gap-0.5 rounded-lg md:rounded'
const ICON_SIZE = 'w-5 h-5 md:w-4 md:h-4'
const LABEL_CLASS = 'text-[10px] leading-none md:hidden'

interface PendingAttachment {
  id: string
  filename: string
  uploading: boolean
  attachment?: Attachment
}

interface ComposerProps {
  threadId: string
  onSend: (content: string, attachments: Attachment[]) => void
  onStop?: () => void
  onCompress?: () => void
  disabled: boolean
  isStreaming?: boolean
  isCompressing?: boolean
  canCompress?: boolean
}

export function Composer({ threadId, onSend, onStop, onCompress, disabled, isStreaming, isCompressing, canCompress }: ComposerProps) {
  const [text, setText] = useState('')
  const [pendingAttachments, setPendingAttachments] = useState<PendingAttachment[]>([])
  const [isDragging, setIsDragging] = useState(false)
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const fileInputRef = useRef<HTMLInputElement>(null)
  const recorder = useVoiceRecorder()
  const isDesktopWidth = useIsDesktopWidth()

  const isUploading = pendingAttachments.some((a) => a.uploading)
  const canSend = !disabled && !isUploading

  const uploadFiles = useCallback(async (files: File[]) => {
    const allowed = files.filter((f) => ACCEPTED_MIME_TYPES.includes(f.type))
    if (allowed.length === 0) return

    const ids = allowed.map(() => shortId())
    const placeholders: PendingAttachment[] = allowed.map((f, i) => ({ id: ids[i], filename: f.name, uploading: true }))
    setPendingAttachments((prev) => [...prev, ...placeholders])

    await Promise.all(
      allowed.map(async (file, i) => {
        const id = ids[i]
        try {
          const result = await chatApi.upload(threadId, file)
          setPendingAttachments((prev) =>
            prev.map((p) => p.id === id ? { ...p, uploading: false, attachment: result } : p)
          )
        } catch {
          setPendingAttachments((prev) => prev.filter((p) => p.id !== id))
        }
      }),
    )
  }, [threadId])

  const handleSend = useCallback(() => {
    const content = text.trim()
    if (!content || !canSend) return
    const attachments = pendingAttachments
      .filter((p) => !p.uploading && p.attachment)
      .map((p) => p.attachment!)
    onSend(content, attachments)
    setText('')
    setPendingAttachments([])
  }, [text, canSend, pendingAttachments, onSend])

  // Toggle dictation: tap to record, tap again to stop + transcribe. The
  // transcript is appended (never replaces) to whatever's already typed, and the
  // textarea keeps focus so the user can edit before sending. Never auto-sends.
  const handleMicClick = useCallback(async () => {
    if (recorder.status === 'recording') {
      const transcript = await recorder.stop()
      if (transcript) {
        setText((prev) => (prev ? `${prev} ${transcript}` : transcript))
      }
      textareaRef.current?.focus()
    } else {
      await recorder.start()
    }
  }, [recorder])

  const handleKeyDown = (e: React.KeyboardEvent) => {
    const submits = shouldSubmitOnEnter({
      key: e.key,
      shiftKey: e.shiftKey,
      isComposing: e.nativeEvent.isComposing,
      isDesktopWidth,
    })
    // Otherwise the keypress falls through to the textarea, which inserts a newline.
    if (!submits) return
    e.preventDefault()
    handleSend()
  }

  const handleFileInput = (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files ?? [])
    uploadFiles(files)
    e.target.value = ''
  }

  const handleDragOver = (e: React.DragEvent) => {
    e.preventDefault()
    setIsDragging(true)
  }

  const handleDragLeave = (e: React.DragEvent) => {
    if (!e.currentTarget.contains(e.relatedTarget as Node)) {
      setIsDragging(false)
    }
  }

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault()
    setIsDragging(false)
    const files = Array.from(e.dataTransfer.files)
    uploadFiles(files)
  }

  const handlePaste = (e: React.ClipboardEvent) => {
    const files = Array.from(e.clipboardData.files).filter((f) => f.type.startsWith('image/'))
    if (files.length > 0) uploadFiles(files)
  }

  const removeAttachment = (id: string) => {
    setPendingAttachments((prev) => prev.filter((p) => p.id !== id))
  }

  return (
    <div
      className={`p-3 flex flex-col gap-2 ${isDragging ? 'ring-2 ring-blue-500 ring-inset rounded-lg' : ''}`}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
    >
      {pendingAttachments.length > 0 && (
        <div className="flex flex-wrap gap-1">
          {pendingAttachments.map((p) => (
            <div key={p.id} className="flex items-center gap-1 text-xs bg-gray-600 rounded px-2 py-1 text-gray-200">
              {p.uploading
                ? <Loader2 className="w-3 h-3 animate-spin flex-shrink-0" />
                : <span className="w-3 h-3 flex-shrink-0">📎</span>
              }
              <span className="max-w-[120px] truncate">{p.filename}</span>
              {!p.uploading && (
                <button onClick={() => removeAttachment(p.id)} className="text-gray-400 hover:text-white ml-0.5">
                  <X className="w-3 h-3" />
                </button>
              )}
            </div>
          ))}
        </div>
      )}
      {recorder.error && (
        <p className="text-xs text-red-400">{recorder.error}</p>
      )}
      <div className="flex flex-col gap-2 md:flex-row md:items-end">
        <input
          ref={fileInputRef}
          type="file"
          accept={ACCEPT_ATTR}
          multiple
          className="hidden"
          onChange={handleFileInput}
        />
        <textarea
          ref={textareaRef}
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={handleKeyDown}
          onPaste={handlePaste}
          placeholder="Type a message..."
          // `rows` isn't responsive, so drive height with min-h: ~3 rows on mobile, 6 on `md`+.
          className="flex-1 min-w-0 bg-gray-700 border border-gray-600 rounded-lg px-3 py-2 text-sm text-white placeholder-gray-400 resize-none focus:outline-none focus:border-blue-500 min-h-[4.5rem] md:min-h-[9rem]"
          rows={3}
        />
        {/* Mobile: full-width row of large thumb targets below the input, each icon-over-label.
            Desktop (md+): compact icon-only column to the right of the input. */}
        <div className="flex flex-row w-full gap-2 md:flex-col md:w-auto md:gap-1 md:flex-shrink-0">
          {/* Send is the mobile-only primary action (desktop keeps Enter-to-send). */}
          <button
            onClick={handleSend}
            disabled={!canSend || text.trim() === ''}
            className={`${BUTTON_BASE} md:hidden bg-blue-600 hover:bg-blue-700 text-white disabled:bg-gray-700 disabled:text-gray-500 disabled:cursor-not-allowed`}
            title="Send message"
          >
            <Send className={ICON_SIZE} />
            <span className={LABEL_CLASS}>Send</span>
          </button>
          {isStreaming && onStop && (
            <button
              onClick={onStop}
              className={`${BUTTON_BASE} bg-gray-600 hover:bg-gray-500 text-white rounded-lg md:rounded-full`}
              title="Stop response"
            >
              <Square className={`${ICON_SIZE} md:hidden`} />
              <span className="hidden md:block leading-none">■</span>
              <span className={LABEL_CLASS}>Stop</span>
            </button>
          )}
          <button
            onClick={handleMicClick}
            disabled={recorder.status === 'transcribing'}
            className={`${BUTTON_BASE} disabled:cursor-not-allowed hover:text-white ${
              recorder.status === 'recording' ? 'text-red-500' : 'text-gray-400'
            }`}
            title={
              recorder.status === 'recording'
                ? 'Stop recording'
                : recorder.status === 'transcribing'
                ? 'Transcribing...'
                : 'Dictate message'
            }
          >
            {recorder.status === 'transcribing'
              ? <Loader2 className={`${ICON_SIZE} animate-spin`} />
              : recorder.status === 'recording'
              ? <Square className={`${ICON_SIZE} animate-pulse`} />
              : <Mic className={ICON_SIZE} />}
            <span className={LABEL_CLASS}>{recorder.status === 'recording' ? 'Stop' : 'Dictate'}</span>
          </button>
          <button
            onClick={() => fileInputRef.current?.click()}
            disabled={isStreaming}
            className={`${BUTTON_BASE} text-gray-400 hover:text-white disabled:text-gray-600 disabled:cursor-not-allowed`}
            title="Attach file"
          >
            <Paperclip className={ICON_SIZE} />
            <span className={LABEL_CLASS}>Attach</span>
          </button>
          {onCompress && (
            <button
              onClick={onCompress}
              disabled={!canCompress || isCompressing || isStreaming}
              className={`${BUTTON_BASE} text-gray-400 hover:text-white disabled:text-gray-600 disabled:cursor-not-allowed`}
              title={isCompressing ? 'Compressing...' : 'Compress thread'}
            >
              {isCompressing ? <Loader2 className={`${ICON_SIZE} animate-spin`} /> : <Layers className={ICON_SIZE} />}
              <span className={LABEL_CLASS}>Compress</span>
            </button>
          )}
        </div>
      </div>
    </div>
  )
}
