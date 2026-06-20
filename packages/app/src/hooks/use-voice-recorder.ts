import { useState, useRef, useCallback } from 'react'
import { chatApi } from '../api.js'

export type RecorderStatus = 'idle' | 'recording' | 'transcribing'

interface UseVoiceRecorderResult {
  status: RecorderStatus
  error: string | null
  start: () => Promise<void>
  // Resolves with the transcript (or null if nothing was captured / it failed),
  // so the composer can append it and refocus.
  stop: () => Promise<string | null>
}

// Owns the imperative media lifecycle: record audio in the browser, then POST the
// clip to /api/transcribe and hand back the text. Per FRONTEND.md, recording flags
// (status/error) are interaction-scoped local state — not server or global state —
// so they live here, mirroring how composer.tsx holds its own ephemeral state.
export function useVoiceRecorder(): UseVoiceRecorderResult {
  const [status, setStatus] = useState<RecorderStatus>('idle')
  const [error, setError] = useState<string | null>(null)

  // Refs, not state: these are imperative browser objects whose identity must
  // survive re-renders and must NOT trigger one when they change mid-recording.
  // The MediaRecorder drives the capture; the MediaStream is the live mic we must
  // explicitly stop (so the OS mic indicator turns off); chunks accumulate the
  // recorded audio between data events.
  const recorderRef = useRef<MediaRecorder | null>(null)
  const streamRef = useRef<MediaStream | null>(null)
  const chunksRef = useRef<Blob[]>([])

  const start = useCallback(async () => {
    setError(null)
    // getUserMedia only exists in a secure context (localhost or HTTPS). On a
    // non-secure origin (plain HTTP that isn't localhost), navigator.mediaDevices
    // is undefined — detect that and surface a clear message instead of crashing.
    if (!navigator.mediaDevices?.getUserMedia) {
      setError('Microphone needs HTTPS or localhost')
      return
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true })
      streamRef.current = stream
      chunksRef.current = []
      const recorder = new MediaRecorder(stream)
      recorder.ondataavailable = (e) => {
        if (e.data.size > 0) chunksRef.current.push(e.data)
      }
      recorderRef.current = recorder
      recorder.start()
      setStatus('recording')
    } catch {
      // Permission denied, no mic, or an unsupported device.
      setError('Microphone permission denied or unavailable')
      releaseStream()
      setStatus('idle')
    }
  }, [])

  function releaseStream() {
    streamRef.current?.getTracks().forEach((track) => track.stop())
    streamRef.current = null
  }

  const stop = useCallback(async (): Promise<string | null> => {
    const recorder = recorderRef.current
    if (!recorder) return null

    // Wait for the recorder to flush its final chunk before assembling the blob.
    const recorded = await new Promise<Blob>((resolve) => {
      recorder.onstop = () => resolve(new Blob(chunksRef.current, { type: recorder.mimeType }))
      recorder.stop()
    })
    recorderRef.current = null
    releaseStream()

    if (recorded.size === 0) {
      setStatus('idle')
      return null
    }

    setStatus('transcribing')
    try {
      const text = await chatApi.transcribe(recorded, recorder.mimeType)
      setStatus('idle')
      return text
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Transcription failed')
      setStatus('idle')
      return null
    }
  }, [])

  return { status, error, start, stop }
}
