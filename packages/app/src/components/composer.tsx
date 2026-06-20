import { useState, useRef, useCallback } from 'react'
import { Layers, Loader2, Mic, Paperclip, Square, X } from 'lucide-react'
import type { Attachment } from '@dialocus/shared'
import { chatApi } from '../api.js'
import { useVoiceRecorder } from '../hooks/use-voice-recorder.js'

function shortId(): string {
  return Math.random().toString(36).slice(2, 9)
}

const ACCEPTED_MIME_TYPES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp', 'application/pdf']
const ACCEPT_ATTR = 'image/*,.pdf'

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
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault()
      handleSend()
    }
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
      <div className="flex items-end gap-2">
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
        <div className="flex flex-col gap-1 flex-shrink-0">
          {isStreaming && onStop && (
            <button
              onClick={onStop}
              className="bg-gray-600 hover:bg-gray-500 text-white rounded-full w-11 h-11 md:w-8 md:h-8 flex items-center justify-center"
              title="Stop response"
            >
              ■
            </button>
          )}
          <button
            onClick={handleMicClick}
            disabled={recorder.status === 'transcribing'}
            className={`hover:text-white disabled:cursor-not-allowed rounded w-11 h-11 md:w-8 md:h-8 flex items-center justify-center ${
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
              ? <Loader2 className="w-4 h-4 animate-spin" />
              : recorder.status === 'recording'
              ? <Square className="w-4 h-4 animate-pulse" />
              : <Mic className="w-4 h-4" />}
          </button>
          <button
            onClick={() => fileInputRef.current?.click()}
            disabled={isStreaming}
            className="text-gray-400 hover:text-white disabled:text-gray-600 disabled:cursor-not-allowed rounded w-11 h-11 md:w-8 md:h-8 flex items-center justify-center"
            title="Attach file"
          >
            <Paperclip className="w-4 h-4" />
          </button>
          {onCompress && (
            <button
              onClick={onCompress}
              disabled={!canCompress || isCompressing || isStreaming}
              className="text-gray-400 hover:text-white disabled:text-gray-600 disabled:cursor-not-allowed rounded w-11 h-11 md:w-8 md:h-8 flex items-center justify-center"
              title={isCompressing ? 'Compressing...' : 'Compress thread'}
            >
              {isCompressing ? <Loader2 className="w-4 h-4 animate-spin" /> : <Layers className="w-4 h-4" />}
            </button>
          )}
        </div>
      </div>
    </div>
  )
}
