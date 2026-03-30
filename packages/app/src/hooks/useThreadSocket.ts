import { useEffect, useRef, useState, useCallback } from 'react'

export type SocketStatus = 'connecting' | 'connected' | 'disconnected' | 'reconnecting'

interface ThreadSocketCallbacks {
  onChunk: (content: string) => void
  onToolActivity: (tool: string, input: string, status: string) => void
  onAssistantMessage: (message: { role: string; content: string; timestamp: string }) => void
  onError: (error: string) => void
  onDone: () => void
  onUserMessage: (message: { role: string; content: string; timestamp: string }) => void
}

interface UseThreadSocketResult {
  send: (content: string) => void
  status: SocketStatus
}

const MAX_RETRIES = 5
const BASE_DELAY = 1000

export function useThreadSocket(
  threadId: string | undefined,
  callbacks: ThreadSocketCallbacks,
): UseThreadSocketResult {
  const [status, setStatus] = useState<SocketStatus>('disconnected')
  const wsRef = useRef<WebSocket | null>(null)
  const lastEventIdRef = useRef<string | null>(null)
  const retriesRef = useRef(0)
  const callbacksRef = useRef(callbacks)
  callbacksRef.current = callbacks

  const connect = useCallback(() => {
    if (!threadId) return

    const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:'
    const ws = new WebSocket(`${protocol}//${window.location.host}/ws/threads/${threadId}`)
    wsRef.current = ws

    setStatus(retriesRef.current > 0 ? 'reconnecting' : 'connecting')

    ws.onopen = () => {
      setStatus('connected')
      retriesRef.current = 0

      // If reconnecting, resume from last seen event
      if (lastEventIdRef.current) {
        ws.send(JSON.stringify({ type: 'resume', lastEventId: lastEventIdRef.current }))
      }
    }

    ws.onmessage = (event) => {
      try {
        const msg = JSON.parse(event.data)
        const { id, type, data: dataStr } = msg
        const data = typeof dataStr === 'string' ? JSON.parse(dataStr) : dataStr

        // Track last event ID for resume
        if (id) {
          lastEventIdRef.current = id
        }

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
            break
          case 'user-message':
            cb.onUserMessage(data)
            break
        }
      } catch {
        // Ignore parse errors
      }
    }

    ws.onclose = () => {
      wsRef.current = null
      if (retriesRef.current < MAX_RETRIES) {
        setStatus('reconnecting')
        const delay = BASE_DELAY * Math.pow(2, retriesRef.current)
        retriesRef.current++
        setTimeout(connect, delay)
      } else {
        setStatus('disconnected')
      }
    }

    ws.onerror = () => {
      // onclose will fire after this
    }
  }, [threadId])

  useEffect(() => {
    connect()
    return () => {
      // Reset retries so cleanup doesn't trigger reconnect
      retriesRef.current = MAX_RETRIES
      wsRef.current?.close()
      wsRef.current = null
      setStatus('disconnected')
    }
  }, [connect])

  const send = useCallback((content: string) => {
    if (wsRef.current?.readyState === WebSocket.OPEN) {
      // Reset last event ID — new message, new stream
      lastEventIdRef.current = null
      wsRef.current.send(JSON.stringify({ type: 'send', content }))
    }
  }, [])

  return { send, status }
}
