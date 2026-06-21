import { test, before, after, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import Fastify, { type FastifyInstance } from 'fastify'
import multipart from '@fastify/multipart'
import { registerTranscribeRoutes } from './transcribe.js'
import { connectDb, closeDb } from '../db.js'

// Real Fastify instance (mirror existing route tests) with multipart registered,
// exactly as index.ts wires it. The OpenAI call is the only thing mocked — we
// swap global fetch per-test and restore it after.
let app: FastifyInstance
const realFetch = globalThis.fetch

// The route now resolves the key via resolveSelfSecret, whose default self-project
// lookup hits Mongo. A throwaway empty test DB holds no `dialocus`-slug project, so
// the lookup returns null and resolution falls through to process.env — exactly the
// pre-self-secrets behavior these cases assert.
before(async () => {
  process.env.MONGODB_DB = 'dialocus_test_transcribe'
  await connectDb()
  app = Fastify()
  await app.register(multipart)
  registerTranscribeRoutes({ app })
  await app.ready()
})
after(async () => {
  await app.close()
  await closeDb()
})
afterEach(() => {
  globalThis.fetch = realFetch
  delete process.env.OPENAI_API_KEY
})

// Build a single-file multipart/form-data body for app.inject.
function audioUpload({ field = 'audio', filename = 'audio.webm', contentType = 'audio/webm', content = 'fake-audio-bytes' } = {}) {
  const boundary = '----dialocustestboundary'
  const head = `--${boundary}\r\nContent-Disposition: form-data; name="${field}"; filename="${filename}"\r\nContent-Type: ${contentType}\r\n\r\n`
  const tail = `\r\n--${boundary}--\r\n`
  const payload = Buffer.concat([Buffer.from(head), Buffer.from(content), Buffer.from(tail)])
  return { payload, headers: { 'content-type': `multipart/form-data; boundary=${boundary}` } }
}

test('locked when OPENAI_API_KEY is unset — and short-circuits before file handling', async () => {
  // No key, and no multipart body at all: a 400 here proves the key check runs
  // before req.file() (which would otherwise throw on the missing content-type).
  const res = await app.inject({ method: 'POST', url: '/api/transcribe' })
  assert.equal(res.statusCode, 400)
  assert.equal(res.json().error, 'Transcription not configured — set OPENAI_API_KEY')
})

test('no audio file → 400', async () => {
  process.env.OPENAI_API_KEY = 'test-key'
  // A multipart body with only a value field — req.file() resolves undefined.
  const boundary = '----dialocustestboundary'
  const payload = Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="foo"\r\n\r\nbar\r\n--${boundary}--\r\n`)
  const res = await app.inject({
    method: 'POST',
    url: '/api/transcribe',
    payload,
    headers: { 'content-type': `multipart/form-data; boundary=${boundary}` },
  })
  assert.equal(res.statusCode, 400)
  assert.equal(res.json().error, 'No audio provided')
})

test('happy path → returns { text }, forwarding model + auth header to OpenAI', async () => {
  process.env.OPENAI_API_KEY = 'test-key'
  let capturedUrl = ''
  let capturedInit: RequestInit | undefined
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    capturedUrl = url
    capturedInit = init
    return { ok: true, status: 200, json: async () => ({ text: 'hello world' }), text: async () => '' }
  }) as unknown as typeof fetch

  const res = await app.inject({ method: 'POST', url: '/api/transcribe', ...audioUpload() })

  assert.equal(res.statusCode, 200)
  assert.deepEqual(res.json(), { text: 'hello world' })
  assert.equal(capturedUrl, 'https://api.openai.com/v1/audio/transcriptions')
  assert.equal((capturedInit?.headers as Record<string, string>).Authorization, 'Bearer test-key')
  const body = capturedInit?.body as FormData
  assert.equal(body.get('model'), 'gpt-4o-mini-transcribe')
})

test('OpenAI non-2xx → 502, and the raw OpenAI body never reaches the client', async () => {
  process.env.OPENAI_API_KEY = 'test-key'
  globalThis.fetch = (async () => ({
    ok: false,
    status: 500,
    json: async () => ({}),
    text: async () => 'OPENAI_INTERNAL_SECRET_DETAIL',
  })) as unknown as typeof fetch

  const res = await app.inject({ method: 'POST', url: '/api/transcribe', ...audioUpload() })

  assert.equal(res.statusCode, 502)
  assert.equal(res.json().error, 'Transcription failed')
  assert.ok(!res.body.includes('OPENAI_INTERNAL_SECRET_DETAIL'))
})
