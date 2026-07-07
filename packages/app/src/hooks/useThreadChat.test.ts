import { test } from 'node:test'
import assert from 'node:assert/strict'
import { turnStreamUrl } from './useThreadChat.js'

// The turn-stream websocket must connect same-origin so it rides whatever proxy
// serves the page (Vite's /ws proxy locally, tailscale serve on 443 remotely).
// A hardcoded API port breaks any origin that doesn't expose it — see T-096.

test('localhost dev: ws, keeps the page port', () => {
  assert.equal(
    turnStreamUrl({ locationProtocol: 'http:', locationHost: 'localhost:3060', turnKey: 'abc' }),
    'ws://localhost:3060/ws/turns/abc',
  )
})

test('https origin (Tailscale): wss, host verbatim with no port added', () => {
  assert.equal(
    turnStreamUrl({ locationProtocol: 'https:', locationHost: 'mac.tail1234.ts.net', turnKey: 'abc' }),
    'wss://mac.tail1234.ts.net/ws/turns/abc',
  )
})
