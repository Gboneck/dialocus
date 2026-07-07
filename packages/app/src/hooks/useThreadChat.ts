import { useEffect, useRef, useState, useCallback } from 'react'
import type { Attachment } from '@dialocus/shared'
import { chatApi } from '../api.js'

export type ChatStatus = 'idle' | 'streaming'

interface ThreadChatCallbacks {
  onChunk: (content: string) => void
  onToolActivity: (tool: string, input: string, status: string) => void
  onAssistantMessage: (message: { role: string; content: string; timestamp: string }) => void
  onError: (error: string) => void
  onDone: () => void
}

interface UseThreadChatResult {
  sendMessage: (threadId: string, content: string, attachments?: Attachment[]) => void
  stopTurn: () => void
  status: ChatStatus
}

const STORAGE_PREFIX = 'dialocus:turn:'

// Same-origin on purpose: the page origin is the only address guaranteed reachable
// from wherever the app is served. Locally, Vite's `/ws` proxy forwards to the API
// (:3061); over Tailscale, `tailscale serve` exposes only 443, so a hardcoded API
// port would point at nothing and streaming would silently die.
export function turnStreamUrl({ locationProtocol, locationHost, turnKey }: {
  locationProtocol: string
  locationHost: string
  turnKey: string
}): string {
  const wsProtocol = locationProtocol === 'https:' ? 'wss:' : 'ws:'
  return `${wsProtocol}//${locationHost}/ws/turns/${turnKey}`
}

export function useThreadChat(
  threadId: string | undefined,
  callbacks: ThreadChatCallbacks,
): UseThreadChatResult {
  const [status, setStatus] = useState<ChatStatus>('idle')
  const wsRef = useRef<WebSocket | null>(null)
  const callbacksRef = useRef(callbacks)
  callbacksRef.current = callbacks

  function connectToTurn(turnKey: string) {
    const ws = new WebSocket(turnStreamUrl({
      locationProtocol: window.location.protocol,
      locationHost: window.location.host,
      turnKey,
    }))
    wsRef.current = ws
    setStatus('streaming')

    ws.onmessage = (event) => {
      try {
        const msg = JSON.parse(event.data)
        const { type, data: dataStr } = msg
        const data = typeof dataStr === 'string' ? JSON.parse(dataStr) : dataStr

        const cb = callbacksRef.current
        switch (type) {
          case 'assistant-chunk':
            cb.onChunk(data.content)
            break
          case 'tool-activity':
            cb.onToolActivity(data.tool ?? '', data.input ?? '', data.status)
            break
          case 'assistant-message':
            cb.onAssistantMessage(data)
            break
          case 'error':
            cb.onError(data.error ?? 'Unknown error')
            break
          case 'done':
            cb.onDone()
            cleanup()
            break
        }
      } catch {
        // Ignore parse errors
      }
    }

    ws.onclose = () => {
      wsRef.current = null
      // If status is still streaming when WS closes unexpectedly, stay streaming
      // (the turn may still be running — user can reload to resume)
    }

    ws.onerror = () => {
      // onclose will fire after this
    }
  }

  function cleanup() {
    setStatus('idle')
    if (threadId) {
      localStorage.removeItem(STORAGE_PREFIX + threadId)
    }
    if (wsRef.current) {
      wsRef.current.close()
      wsRef.current = null
    }
  }

  // On mount / thread change: reset state, check localStorage for a pending turn to resume
  useEffect(() => {
    if (!threadId) return
    setStatus('idle')
    const pendingTurnKey = localStorage.getItem(STORAGE_PREFIX + threadId)
    if (pendingTurnKey) {
      connectToTurn(pendingTurnKey)
    }
    return () => {
      // Disconnect on unmount but don't clear localStorage (allow resume)
      if (wsRef.current) {
        wsRef.current.close()
        wsRef.current = null
      }
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [threadId])

  const sendMessage = useCallback(async (tid: string, content: string, attachments?: Attachment[]) => {
    try {
      const { turnKey } = await chatApi.send(tid, { content, attachments })
      localStorage.setItem(STORAGE_PREFIX + tid, turnKey)
      connectToTurn(turnKey)
    } catch (err: any) {
      callbacksRef.current.onError(err.message ?? 'Failed to send message')
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const stopTurnFn = useCallback(async () => {
    if (!threadId) return
    const turnKey = localStorage.getItem(STORAGE_PREFIX + threadId)
    if (!turnKey) return
    try {
      await chatApi.stop(threadId, turnKey)
    } catch {
      // Process may have already exited
    }
    if (wsRef.current) {
      wsRef.current.close()
      wsRef.current = null
    }
    cleanup()
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [threadId])

  return { sendMessage, stopTurn: stopTurnFn, status }
}
