import type { FastifyInstance } from 'fastify'
import { resolveSelfSecret } from '../self-secrets.js'

// The transcription model. Swap to `gpt-4o-transcribe` for higher accuracy at
// double the price; `gpt-4o-mini-transcribe` is OpenAI's recommended default and
// plenty for dictation.
// REVISIT: streaming upgrade path is OpenAI's GPT-Realtime-Whisper (websocket,
// word-by-word). It needs a streaming pipeline well beyond this batch route and
// buys nothing while the user reviews the transcript before sending.
const TRANSCRIBE_MODEL = 'gpt-4o-mini-transcribe'

const OPENAI_TRANSCRIBE_URL = 'https://api.openai.com/v1/audio/transcriptions'

// OpenAI rejects audio above 25 MB; catch it here with a clear message rather
// than forwarding a doomed request.
const MAX_AUDIO_BYTES = 25 * 1024 * 1024

// Browsers record webm (Chrome) or mp4 (Safari); OpenAI infers the format from
// the filename extension, so derive one from the upload's mime type.
function filenameForMime(mimetype: string): string {
  if (mimetype.includes('mp4')) return 'audio.mp4'
  if (mimetype.includes('mpeg')) return 'audio.mp3'
  if (mimetype.includes('wav')) return 'audio.wav'
  return 'audio.webm'
}

// This is the app's first direct third-party AI API call — every other AI
// interaction spawns the `claude` CLI. It's stateless: audio streams
// browser → here → OpenAI and is never persisted. The key is read at request
// time so the feature locks/unlocks without a restart.
export function registerTranscribeRoutes({ app }: { app: FastifyInstance }): void {
  app.post('/api/transcribe', async (req, reply) => {
    const key = await resolveSelfSecret({ key: 'OPENAI_API_KEY' })
    if (!key) {
      return reply.code(400).send({ error: 'Transcription not configured — set OPENAI_API_KEY' })
    }

    const data = await req.file()
    if (!data) return reply.code(400).send({ error: 'No audio provided' })

    const audio = await data.toBuffer()
    if (audio.byteLength > MAX_AUDIO_BYTES) {
      return reply.code(400).send({ error: 'Audio too large (max 25 MB)' })
    }

    const form = new FormData()
    form.append('file', new Blob([new Uint8Array(audio)], { type: data.mimetype }), filenameForMime(data.mimetype))
    form.append('model', TRANSCRIBE_MODEL)

    const res = await fetch(OPENAI_TRANSCRIBE_URL, {
      method: 'POST',
      headers: { Authorization: `Bearer ${key}` },
      body: form,
    })

    if (!res.ok) {
      // Log the real failure server-side; never leak OpenAI's body to the client.
      const body = await res.text().catch(() => '')
      app.log.error(`OpenAI transcription failed: ${res.status} ${body}`)
      return reply.code(502).send({ error: 'Transcription failed' })
    }

    const { text } = (await res.json()) as { text: string }
    return { text }
  })
}
